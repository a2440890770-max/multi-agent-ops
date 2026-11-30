import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Process environment wins, then .env, with .env.memory filling missing values. */
export function loadAgentEnvironment(
  directory = fileURLToPath(new URL('../../', import.meta.url)),
) {
  for (const name of ['.env', '.env.memory']) {
    const path = resolve(directory, name);
    if (existsSync(path)) process.loadEnvFile(path);
  }
}
