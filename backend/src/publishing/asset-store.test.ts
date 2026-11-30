import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { PublicationAssetStore } from './asset-store.js';
test('成品图片完整解码并保留原字节；伪造、截断和篡改被拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'publication-assets-'));
  try {
    const store = new PublicationAssetStore(root),
      bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
        .png()
        .toBuffer();
    const f = await store.save(bytes, 'source.png');
    assert.deepEqual(await store.read(f.key, f.metadata), bytes);
    await assert.rejects(store.save(Buffer.from('<svg/>'), 'x.png'));
    await assert.rejects(store.save(bytes.subarray(0, 24), 'broken.png'));
    await writeFile(join(root, f.key), Buffer.alloc(bytes.length));
    await assert.rejects(store.read(f.key, f.metadata), /ASSET_CHANGED/);
    await assert.rejects(store.read('../escape', f.metadata));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
