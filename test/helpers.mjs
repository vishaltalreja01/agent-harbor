import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, subscriptionEnv } from '../src/process.mjs';
import { classifyResult } from '../src/providers.mjs';

export function fixtureAdapter(mode) {
  return { preflight: () => ({ ok: true }), classify: classifyResult,
    command: () => ({ file: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url)), mode], env: subscriptionEnv() }) };
}
export function fixtureRoot() { return mkdtempSync(join(tmpdir(), 'agent-control-')); }
export function initRepo(root) {
  const repo = join(root, 'repo');
  command('git', ['init', repo]);
  command('git', ['-C', repo, '-c', 'user.name=Agent Control Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'fixture']);
  return repo;
}
