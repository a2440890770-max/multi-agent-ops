import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const python = process.env.REPOSITORY_GRAPHIFY_PYTHON;
const scripts = fileURLToPath(new URL('../repository/scripts/', import.meta.url));
const run = async (name: string, args: string[]) =>
  (await execute(process.execPath, [join(scripts, name), ...args], { timeout: 60000 })).stdout;

test(
  'real Graphify navigation is metered without source evidence; cache follows source bytes and excludes unsafe paths',
  { skip: !python, timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'graphify-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const checkout = join(root, 'checkout');
    const out = join(root, 'out');
    await mkdir(join(checkout, 'src'), { recursive: true });
    await writeFile(
      join(checkout, 'src/main.ts'),
      "import { answer } from './value.js';\nexport function getAnswer() { return answer(); }\n",
    );
    await writeFile(join(checkout, 'src/value.ts'), 'export function answer() { return 42; }\n');
    await writeFile(join(checkout, '.env'), 'SECRET=excluded\n');
    await writeFile(join(root, 'outside.ts'), 'export function secretOutside() {}\n');
    await symlink(join(root, 'outside.ts'), join(checkout, 'src/link.ts'));
    await execute('git', ['init', '--quiet', checkout]);
    await execute('git', ['-C', checkout, 'add', '.']);
    await execute('git', [
      '-C',
      checkout,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'fixture',
    ]);
    await run('repo-scan.mjs', ['--repo', checkout, '--out', out]);
    const state = join(out, 'budget.json');
    await run('source-access.mjs', [
      'init',
      '--snapshot',
      join(out, 'snapshot.json'),
      '--out',
      state,
      '--autonomous',
      'true',
      '--max-tokens',
      '2000',
    ]);
    const build = async () =>
      JSON.parse(
        await run('graphify-index.mjs', [
          'build',
          '--snapshot',
          join(out, 'snapshot.json'),
          '--out',
          out,
          '--cache',
          join(root, 'cache'),
          '--python',
          python!,
        ]),
      );
    const first = await build();
    assert.equal(first.version, '0.9.105');
    assert.equal(first.cacheHit, false);
    assert.equal(first.files, 2);
    const graph = await readFile(first.graphFile, 'utf8');
    assert.doesNotMatch(graph, /secretOutside|SECRET=excluded/);
    assert.match(graph, /getAnswer/);
    const nodes = JSON.parse(graph).nodes as { id: string; label: string; source_file: string }[];
    assert.equal(nodes.find((n) => n.label === 'getAnswer()')?.source_file, 'src/main.ts');
    const second = await build();
    assert.equal(second.cacheHit, true);
    assert.equal(first.key, second.key);
    await assert.rejects(
      run('graphify-index.mjs', [
        'build',
        '--snapshot',
        join(out, 'snapshot.json'),
        '--out',
        out,
        '--cache',
        join(root, 'cache'),
        '--python',
        join(root, 'missing-python'),
      ]),
    );
    const result = join(out, 'query.txt');
    await run('graphify-index.mjs', [
      'query',
      '--graph',
      first.graphFile,
      '--query',
      'getAnswer',
      '--result',
      result,
      '--python',
      python!,
      '--budget',
      '500',
    ]);
    const output = await run('source-access.mjs', ['graph', '--state', state, '--result', result]);
    assert.match(output, /getAnswer/);
    assert.match(output, /src\/main.ts/);
    await run('graphify-index.mjs', [
      'query',
      '--graph',
      first.graphFile,
      '--query',
      nodes.find((n) => n.label === 'getAnswer()')!.id,
      '--result',
      result,
      '--python',
      python!,
      '--budget',
      '500',
    ]);
    assert.match(await readFile(result, 'utf8'), /getAnswer/);
    await run('graphify-index.mjs', [
      'query',
      '--graph',
      first.graphFile,
      '--query',
      'missing/path.ts::getAnswer',
      '--result',
      result,
      '--python',
      python!,
      '--budget',
      '500',
    ]);
    assert.match(await readFile(result, 'utf8'), /No matching node for path::symbol/);
    const budget = JSON.parse(await readFile(state, 'utf8'));
    assert.equal(budget.usage.files, 0);
    assert.equal(budget.usage.lines, 0);
    assert.ok(budget.usage.tokens > 0);
    assert.equal(budget.reads[0].kind, 'graph');
    assert.equal(budget.reads[0].start, undefined);
    await writeFile(join(checkout, 'src/value.ts'), 'export function answer() { return 43; }\n');
    const third = await build();
    assert.notEqual(third.key, first.key);
    assert.equal(third.cacheHit, false);
    await writeFile(result, 'x'.repeat(12000));
    await assert.rejects(
      run('source-access.mjs', ['graph', '--state', state, '--result', result]),
      /REPOSITORY_HARD_LIMIT/,
    );
    assert.equal(JSON.parse(await readFile(state, 'utf8')).usage.tokens, budget.usage.tokens);
  },
);
