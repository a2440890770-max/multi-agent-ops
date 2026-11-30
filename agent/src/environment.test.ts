import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Agent loads memory config and preserves process > .env > .env.memory precedence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-environment-'));
  try {
    await writeFile(
      join(directory, '.env'),
      'OPS_ENV_TEST_COMMON=main\nOPS_ENV_TEST_PROCESS=file\n',
    );
    await writeFile(
      join(directory, '.env.memory'),
      'OPS_ENV_TEST_COMMON=memory\nOPS_ENV_TEST_MEMORY=memory-only\nOPS_ENV_TEST_PROCESS=memory\n',
    );
    const output = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `import { loadAgentEnvironment } from ${JSON.stringify(new URL('./environment.ts', import.meta.url).href)};
         loadAgentEnvironment(${JSON.stringify(directory)});
         console.log(JSON.stringify([process.env.OPS_ENV_TEST_COMMON, process.env.OPS_ENV_TEST_MEMORY, process.env.OPS_ENV_TEST_PROCESS]));`,
      ],
      {
        env: {
          ...process.env,
          OPS_ENV_TEST_PROCESS: 'process',
          OPS_ENV_TEST_COMMON: undefined,
          OPS_ENV_TEST_MEMORY: undefined,
        },
        encoding: 'utf8',
      },
    );
    assert.deepEqual(JSON.parse(output), ['main', 'memory-only', 'process']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Agent can start without optional local environment files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-environment-empty-'));
  try {
    const { loadAgentEnvironment } = await import('./environment.js');
    assert.doesNotThrow(() => loadAgentEnvironment(directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
