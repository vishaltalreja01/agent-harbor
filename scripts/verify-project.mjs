import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { subscriptionEnv } from '../src/process.mjs';
const root = process.cwd();
const artifactDir = process.env.CEZ_ARTIFACTS_DIR;
let argv;
const custom = join(root, '.ai/cezar/verification.json');
if (existsSync(custom)) argv = JSON.parse(readFileSync(custom, 'utf8')).argv;
else if (existsSync(join(root, 'package.json'))) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (pkg.scripts?.test) {
    const manager = pkg.packageManager?.split('@')[0] || (existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : 'npm');
    argv = [manager, 'test'];
  }
}
if (!Array.isArray(argv) || !argv.length || argv.some(a => typeof a !== 'string' || !a || a.includes('\0'))) {
  console.error('No test command configured. Add .ai/cezar/verification.json with {"argv":["your-test-program","argument"]}. No verification has been claimed.');
  process.exitCode = 2;
} else {
  console.log(`Running repository verification: ${argv.join(' ')}`);
  const result = spawnSync(argv[0], argv.slice(1), { cwd: root, env: subscriptionEnv(), stdio: 'inherit', timeout: 20 * 60 * 1000 });
  const code = result.error || result.signal ? 1 : result.status ?? 1;
  if (result.error) console.error(result.error.message);
  if (artifactDir) writeFileSync(join(artifactDir, 'verification.json'), JSON.stringify({ argv, exitCode: code, at: new Date().toISOString() }, null, 2), { mode: 0o600 });
  process.exitCode = code;
}
