import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { subscriptionEnv } from '../src/process.mjs';
const artifacts = process.env.CEZ_ARTIFACTS_DIR;
if (!artifacts) throw new Error('Run this as a Cezar workflow step.');
const verification = JSON.parse(readFileSync(join(artifacts, 'verification.json'), 'utf8'));
if (verification.exitCode !== 0) throw new Error('Local PR preparation requires successful verification.');
function git(args, diff = false) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    encoding: 'utf8', env: subscriptionEnv(), maxBuffer: 32 * 1024 * 1024, timeout: 15000,
  });
  if (result.error || !(result.status === 0 || diff && result.status === 1)) throw new Error(result.error?.message || result.stderr || 'Git inspection failed.');
  return result.stdout;
}
const base = process.env.CEZ_BASE || 'HEAD';
const branch = git(['branch', '--show-current']).trim();
const status = git(['status', '--short']);
let patch = git(['diff', '--binary', '--no-ext-diff', '--no-textconv', base, '--']);
for (const file of git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
  if (file.startsWith('.ai/cezar/') || file.startsWith('.cezar/')) continue;
  patch += git(['diff', '--no-index', '--binary', '--no-ext-diff', '--no-textconv', '--', '/dev/null', file], true);
}
let notes = '';
if (process.env.CEZ_HANDOFF_FILE) try { notes = readFileSync(process.env.CEZ_HANDOFF_FILE, 'utf8').slice(-20000); } catch {}
writeFileSync(join(artifacts, 'changes.patch'), patch, { mode: 0o600 });
writeFileSync(join(artifacts, 'pull-request.md'), `# Local review package\n\nBranch: ${branch}\nBase: ${base}\n\n## Verification\n\nCommand: ${verification.argv.join(' ')}\nResult: passed at ${verification.at}\n\n## Working tree\n\n\x60\x60\x60\n${status}\x60\x60\x60\n\n## Agent handoff and review notes\n\n${notes || 'Inspect the Cezar task transcript for the implementation and independent review.'}\n\nPublication is disabled. No branch was pushed and no PR was opened.\n`, { mode: 0o600 });
console.log(`Local review prepared: ${join(artifacts, 'pull-request.md')}\nPatch: ${join(artifacts, 'changes.patch')}\nNo push or PR operation was performed.`);
