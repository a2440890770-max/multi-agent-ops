import fs from 'node:fs';
import path from 'node:path';

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--'))
      throw new Error(`Missing value for --${key}`);
    args[key] = argv[++i];
  }
  return args;
}
export const ignoredDirs = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.turbo',
  'dist',
  'build',
  'coverage',
  'vendor',
  'target',
  '.cache',
  '.idea',
  '.vscode',
  '.mypy_cache',
  '.pytest_cache',
  'out',
]);
export function sensitive(name) {
  const b = name.toLowerCase();
  return (
    /^\.env(?:\..*)?$/.test(b) ||
    ['.npmrc', '.pypirc', '.git-credentials', 'credentials.json', 'id_rsa', 'id_ed25519'].includes(
      b,
    ) ||
    /\.(pem|p12|pfx|key|keystore|crt|cer)$/i.test(b) ||
    /^secrets?\.(json|ya?ml|txt)$/i.test(b)
  );
}
export function binaryLike(name) {
  return /\.(png|jpg|jpeg|webp|gif|ico|bmp|pdf|zip|tar|gz|7z|exe|dll|so|dylib|woff2?|ttf|otf|mp3|mp4|mov|sqlite|db|class|pyc|wasm|bin|lockb)$/i.test(
    name,
  );
}
export function relativeSafe(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\0')
  )
    throw new Error('Invalid source path');
  const normalized = relative.split('/').join(path.sep);
  const candidate = path.resolve(root, normalized);
  if (candidate === root || !candidate.startsWith(root + path.sep))
    throw new Error('Path escapes repository');
  const actual = fs.realpathSync(candidate);
  const realRoot = fs.realpathSync(root);
  if (!actual.startsWith(realRoot + path.sep)) throw new Error('Path resolves outside repository');
  const stats = fs.lstatSync(candidate);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('Not a regular source file');
  for (const fragment of path.relative(root, candidate).split(path.sep)) {
    if (sensitive(fragment) || ignoredDirs.has(fragment))
      throw new Error('Sensitive/ignored path is excluded');
  }
  if (binaryLike(path.basename(candidate))) throw new Error('Binary-like source excluded');
  return candidate;
}
export function* walkFiles(root, maxDepth = 16, excludePaths = new Set()) {
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (let i = entries.length - 1; i >= 0; i--) {
      const ent = entries[i],
        full = path.join(dir, ent.name);
      if (excludePaths.has(full) || ent.isSymbolicLink() || sensitive(ent.name)) continue;
      if (ent.isDirectory()) {
        if (depth < maxDepth && !ignoredDirs.has(ent.name))
          stack.push({ dir: full, depth: depth + 1 });
      } else if (ent.isFile())
        yield {
          full,
          relative: path.relative(root, full).split(path.sep).join('/'),
          name: ent.name,
        };
    }
  }
}
export function readTextLimited(file, maxBytes = 256 * 1024) {
  const stat = fs.statSync(file);
  if (stat.size > maxBytes) throw new Error(`File exceeds ${maxBytes} byte scan limit`);
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error('Binary content excluded');
  return buf.toString('utf8');
}

// The scan limit bounds local I/O. Only the requested lines are retained or sent to the model.
export function readSourceWindow(file, start, end, maxWindowBytes = 256 * 1024) {
  const maxScanBytes = 16 * 1024 * 1024;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Not a regular source file');
    if (stat.size > maxScanBytes) throw new Error(`File exceeds ${maxScanBytes} byte scan limit`);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const parts = [];
    let line = 1;
    let scanned = 0;
    let retained = 0;
    let endedWithNewline = false;
    for (;;) {
      const size = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!size) break;
      scanned += size;
      if (scanned > maxScanBytes) throw new Error('File exceeded byte scan limit');
      const chunk = buffer.subarray(0, size);
      if (chunk.includes(0)) throw new Error('Binary content excluded');
      endedWithNewline = chunk[size - 1] === 10;
      let offset = 0;
      while (offset < size) {
        const newline = chunk.indexOf(10, offset);
        const next = newline < 0 ? size : newline + 1;
        if (line >= start && line <= end) {
          retained += next - offset;
          if (retained > maxWindowBytes) throw new Error('Source window exceeds byte scan limit');
          parts.push(Buffer.from(chunk.subarray(offset, next)));
        }
        if (newline >= 0) line++;
        offset = next;
      }
    }
    const content = Buffer.concat(parts).toString('utf8');
    const lines = content.split(/\r?\n/);
    if (content.endsWith('\n')) lines.pop();
    return { lines: content ? lines : [], count: !scanned ? 0 : line - Number(endedWithNewline) };
  } finally {
    fs.closeSync(fd);
  }
}
export function lineCount(content) {
  return content === '' ? 0 : content.split(/\r?\n/).length - (content.endsWith('\n') ? 1 : 0);
}
export function asInt(value, fallback, min, max) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`Expected integer in [${min}, ${max}], got ${value}`);
  return n;
}

/** Bounded metadata index, independent of the much smaller model-facing sample. */
export function repositoryIndex(
  root,
  { maxFiles = 50000, maxDirectories = 10000, maxDepth = 16, excludePaths = new Set() } = {},
) {
  const queue = [{ dir: root, depth: 0 }];
  const files = [];
  let directories = 0,
    complete = true;
  const reasons = new Set();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (directories >= maxDirectories) {
      complete = false;
      reasons.add('directory_limit');
      break;
    }
    const { dir, depth } = queue[cursor];
    directories++;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      complete = false;
      reasons.add('unreadable_directory');
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (excludePaths.has(full) || entry.isSymbolicLink() || sensitive(entry.name)) continue;
      if (entry.isDirectory()) {
        if (ignoredDirs.has(entry.name)) continue;
        if (depth >= maxDepth) {
          complete = false;
          reasons.add('depth_limit');
        } else if (queue.length >= maxDirectories) {
          complete = false;
          reasons.add('directory_limit');
        } else queue.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (files.length >= maxFiles) {
          complete = false;
          reasons.add('file_limit');
          break;
        }
        try {
          files.push({
            path: path.relative(root, full).split(path.sep).join('/'),
            size_bytes: fs.statSync(full).size,
            kind: binaryLike(entry.name) ? 'binary' : 'text-or-unknown',
          });
        } catch {
          complete = false;
          reasons.add('unreadable_file');
        }
      }
    }
    if (reasons.has('file_limit')) break;
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    files,
    coverage: {
      complete,
      reasons: [...reasons],
      indexed_files: files.length,
      examined_directories: directories,
      max_files: maxFiles,
      max_directories: maxDirectories,
      max_depth: maxDepth,
    },
  };
}

export function sourcePriority(relative) {
  const name = path.posix.basename(relative);
  const manifest =
    /^(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|requirements\.txt|tsconfig\.json|Dockerfile|docker-compose\.yml|compose\.yaml|Gemfile|composer\.json|Pipfile|mix\.exs)$/i.test(
      name,
    );
  if (!relative.includes('/') && manifest) return 1000;
  if (!relative.includes('/') && /^readme(?:\.|$)/i.test(name)) return 950;
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|h|cpp|cs|rb|php|ex|exs)$/i.test(name))
    return /(^|\/)(tests?|specs?|examples?|__tests__)(\/|$)|\.(test|spec)\./i.test(relative)
      ? 180
      : 300;
  if (manifest) return 250;
  if (/\.(md|mdx|rst|txt)$/i.test(name)) return 50;
  return binaryLike(name) ? 0 : 100;
}

/** Round-robin top-level branches; documentation volume cannot consume the whole sample. */
export function sampleRepositoryFiles(files, limit) {
  const groups = new Map();
  for (const file of files) {
    const key = file.path.includes('/') ? file.path.split('/')[0] : '.';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  const buckets = [...groups.values()]
    .map((items) =>
      items.sort(
        (a, b) => sourcePriority(b.path) - sourcePriority(a.path) || a.path.localeCompare(b.path),
      ),
    )
    .sort(
      (a, b) =>
        sourcePriority(b[0].path) - sourcePriority(a[0].path) || a[0].path.localeCompare(b[0].path),
    );
  const selected = [];
  for (let row = 0; selected.length < limit; row++) {
    let added = false;
    for (const bucket of buckets)
      if (bucket[row] && selected.length < limit) {
        selected.push(bucket[row]);
        added = true;
      }
    if (!added) break;
  }
  return selected.sort((a, b) => a.path.localeCompare(b.path));
}

/** Search scopes are repository-relative directories or files, never external paths. */
export function relativeSearchScope(root, relative) {
  if (relative === undefined) return root;
  if (
    typeof relative !== 'string' ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative.includes('\0') ||
    relative
      .split('/')
      .some((p) => !p || p === '.' || p === '..' || sensitive(p) || ignoredDirs.has(p))
  )
    throw new Error('Sensitive/ignored or invalid source path');
  const candidate = path.resolve(root, relative),
    realRoot = fs.realpathSync(root),
    actual = fs.realpathSync(candidate);
  if (!actual.startsWith(realRoot + path.sep)) throw new Error('Path resolves outside repository');
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Not a regular source path');
  }
  return candidate;
}
