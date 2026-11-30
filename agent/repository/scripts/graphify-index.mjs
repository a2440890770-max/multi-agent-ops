/** Host-only code indexing; never executes the analyzed repository. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs, relativeSafe, readTextLimited } from './lib/common.mjs';

const execute = promisify(execFile);
const bridge = fileURLToPath(new URL('./graphify-bridge.py', import.meta.url));
const [op, ...argv] = process.argv.slice(2);
const args = parseArgs(argv);
const python = args.python || 'python3';
const runtime = Object.fromEntries(
  ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SystemRoot']
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);
async function pythonCall(values) {
  const child = execute(python, ['-I', bridge, ...values], {
    env: { ...runtime, GRAPHIFY_BACKEND: 'none', GRAPHIFY_QUERY_LOG_DISABLE: '1' },
    timeout: op === 'build' ? 180000 : 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const abort = () => child.child.kill('SIGTERM');
  process.once('SIGTERM', abort);
  try {
    return (await child).stdout;
  } finally {
    process.removeListener('SIGTERM', abort);
  }
}

if (op === 'build') {
  const started = Date.now();
  // A cached graph does not establish that the query runtime is still usable.
  await pythonCall(['version', '-']);
  const snapshot = JSON.parse(await fs.readFile(args.snapshot, 'utf8'));
  const cache = path.resolve(args.cache);
  const stage = path.join(path.resolve(args.out), 'graphify-source');
  await fs.mkdir(stage, { recursive: true, mode: 0o700 });
  const files = [];
  let skipped = 0,
    bytes = 0;
  const digest = createHash('sha256').update('graphify-0.9.105-adapter-2');
  for (const entry of snapshot.file_index) {
    const name = entry.path;
    if (
      !/\.(?:[cm]?js|jsx|tsx?|py|go|rs|java|kt|c|h|cpp|hpp|cs|rb|php|swift|scala|lua|sh|sql|vue|svelte)$/.test(
        name,
      ) &&
      !/(^|\/)(?:package\.json|tsconfig[^/]*\.json|jsconfig\.json|pyproject\.toml|go\.mod|Cargo\.toml|pnpm-workspace\.yaml)$/.test(
        name,
      )
    )
      continue;
    try {
      const source = relativeSafe(snapshot.repository.local_path, name);
      const body = readTextLimited(source, 512 * 1024);
      const size = Buffer.byteLength(body);
      if (files.length >= 20000 || bytes + size > 64 * 1024 * 1024) {
        skipped++;
        continue;
      }
      const target = path.join(stage, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body, { mode: 0o600 });
      files.push(name);
      bytes += size;
      digest.update(JSON.stringify([name, body]));
    } catch {
      skipped++;
    }
  }
  const key = digest.update(JSON.stringify(snapshot.index_coverage)).digest('hex');
  await fs.mkdir(cache, { recursive: true, mode: 0o700 });
  const graphFile = path.join(cache, `${key}.json`);
  const metadataFile = path.join(cache, `${key}.meta.json`);
  let metadata;
  let cacheHit = false;
  try {
    metadata = JSON.parse(await fs.readFile(metadataFile, 'utf8'));
    await fs.access(graphFile);
    cacheHit = true;
  } catch {
    const pathsFile = path.join(path.resolve(args.out), 'graphify-files.json');
    const temporary = `${graphFile}.${process.pid}.tmp`;
    await fs.writeFile(pathsFile, JSON.stringify(files), { mode: 0o600 });
    try {
      metadata = JSON.parse(
        await pythonCall([
          'build',
          stage,
          pathsFile,
          path.join(args.out, 'graphify-ast'),
          temporary,
        ]),
      );
      await fs.chmod(temporary, 0o600);
      await fs.rename(temporary, graphFile);
      await fs.writeFile(metadataFile, JSON.stringify(metadata), { mode: 0o600 });
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  await fs.rm(stage, { recursive: true, force: true });
  console.log(
    JSON.stringify({
      ...metadata,
      graphFile,
      key,
      cacheHit,
      files: files.length,
      skipped,
      indexCoverage: snapshot.index_coverage,
      bytes,
      durationMs: Date.now() - started,
      mode: 'code-only',
    }),
  );
} else if (op === 'query') {
  // Extra byte bound: Graphify's token budget is approximate, not a hard output cap.
  const output = await pythonCall([
    'query',
    args.graph,
    args.query,
    args.depth || '1',
    args.budget || '1000',
  ]);
  const cap = Number(args.budget || '1000') * 4;
  const buffer = Buffer.from(output);
  const text =
    buffer.length > cap
      ? buffer.subarray(0, Math.max(0, cap - 80)).toString('utf8') +
        '\n[truncated; narrow the query]\n'
      : output;
  await fs.writeFile(args.result, text, { mode: 0o600 });
  console.log(JSON.stringify({ bytes: Buffer.byteLength(text) }));
} else throw new Error('Unknown Graphify operation');
