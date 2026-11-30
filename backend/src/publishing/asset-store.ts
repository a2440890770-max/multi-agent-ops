import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, unlink, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { PUBLICATION_IMAGE_LIMIT, type PublicationAsset } from '@multi-agent-ops/shared';
import { AuthError } from '../auth.js';

export class PublicationAssetStore {
  readonly root: string;
  constructor(
    root = process.env.PUBLISHER_ASSET_DIR ??
      join(homedir(), '.multi-agent-ops/publication-assets'),
  ) {
    this.root = resolve(root);
    if (this.root === '/' || this.root === homedir() || this.root === process.cwd())
      throw new Error('素材目录必须独立');
  }
  private async directory() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const s = await lstat(this.root);
    if (!s.isDirectory() || s.isSymbolicLink()) throw new Error('素材目录无效');
    await chmod(this.root, 0o700);
  }
  private path(key: string) {
    if (!/^[a-f0-9-]{36}\.(png|jpg)$/.test(key)) throw new Error('无效存储键');
    return join(this.root, key);
  }
  async save(bytes: Buffer, name: string) {
    if (!bytes.length || bytes.length > PUBLICATION_IMAGE_LIMIT)
      throw new AuthError(400, 'VALIDATION_ERROR', '图片必须在 20 MiB 以内。');
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!png && !jpeg)
      throw new AuthError(400, 'VALIDATION_ERROR', '只接收真实 JPEG 或 PNG 图片。');
    const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
    let width: number, height: number;
    try {
      const meta = await image.metadata();
      if (
        !meta.width ||
        !meta.height ||
        (meta.pages ?? 1) !== 1 ||
        !['png', 'jpeg'].includes(meta.format ?? '')
      )
        throw new Error('invalid');
      await image.stats(); // Decode the original, do not silently accept a header-only image.
      width = meta.width;
      height = meta.height;
    } catch {
      throw new AuthError(400, 'VALIDATION_ERROR', '图片无法完整解码、含动画或超过 4000 万像素。');
    }
    const id = randomUUID();
    const key = `${id}.${png ? 'png' : 'jpg'}`;
    const metadata: PublicationAsset = {
      id,
      name:
        Array.from(name)
          .map((c) => (c.charCodeAt(0) < 32 || c === '/' || c === '\\' ? '_' : c))
          .join('')
          .slice(0, 180) || key,
      mimeType: png ? 'image/png' : 'image/jpeg',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      width,
      height,
    };
    await this.directory();
    const file = await open(
      this.path(key),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    return { key, metadata };
  }
  async read(key: string, metadata: PublicationAsset) {
    const path = this.path(key);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== metadata.bytes)
      throw new Error('ASSET_CHANGED');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      bytes = await file.readFile();
    } finally {
      await file.close();
    }
    if (createHash('sha256').update(bytes).digest('hex') !== metadata.sha256)
      throw new Error('ASSET_CHANGED');
    return bytes;
  }
  async remove(key: string) {
    await unlink(this.path(key));
  }
  async cleanupOrphans(referenced: ReadonlySet<string>, now = Date.now()) {
    await this.directory();
    for (const name of (await readdir(this.root)).slice(0, 1000)) {
      if (!/^[a-f0-9-]{36}\.(png|jpg)$/.test(name) || referenced.has(name)) continue;
      const info = await lstat(this.path(name));
      if (info.isFile() && !info.isSymbolicLink() && info.mtimeMs < now - 86400000)
        await unlink(this.path(name));
    }
  }
}
