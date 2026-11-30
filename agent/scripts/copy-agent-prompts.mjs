import { copyFile, mkdir, rm } from 'node:fs/promises';

// tsc emits JavaScript only. Ship each role document beside its runtime loader.
for (const role of ['content', 'research']) {
  const source = new URL(`../src/agents/${role}/agent.md`, import.meta.url);
  const target = new URL(`../dist/agents/${role}/agent.md`, import.meta.url);
  await mkdir(new URL('.', target), { recursive: true });
  await copyFile(source, target);
}

// tsc does not remove outputs of deleted source files. Retire only these generated modules.
for (const name of [
  'content/integration',
  'research/integration',
  'research/production',
  'research/project-generation',
]) {
  for (const extension of ['js', 'd.ts', 'js.map']) {
    await rm(new URL(`../dist/agents/${name}.${extension}`, import.meta.url), { force: true });
  }
}
