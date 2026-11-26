import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectRoot, initializePolicy, configureCezar } from '../src/cezar-policy.mjs';
import { applyCezarCompatibility } from '../src/cezar-compatibility.mjs';

if (process.platform !== 'linux' || Number(process.versions.node.split('.')[0]) < 24) {
  throw new Error('This setup supports Linux with Node.js 24 or newer. The optional service also requires user systemd.');
}

const tools = [
  { directory: 'cezar', name: '@open-mercato/cezar', version: '0.20.0' },
  { directory: 'gemini', name: '@google/gemini-cli', version: '0.71.1' },
];
for (const tool of tools) {
  const prefix = join(projectRoot, '.tools', tool.directory);
  let installed;
  try { installed = JSON.parse(readFileSync(join(prefix, 'node_modules', tool.name, 'package.json'), 'utf8')).version; }
  catch { /* install a missing tool */ }
  if (installed === tool.version) continue;
  console.log(`Installing ${tool.name}@${tool.version} locally...`);
  const result = spawnSync('npm', ['install', '--prefix', prefix, '--ignore-scripts', '--save-exact',
    `${tool.name}@${tool.version}`], { cwd: projectRoot, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || `Installation of ${tool.name} failed. Rerun npm run setup after resolving the npm error.`);
}
applyCezarCompatibility();
const policy = initializePolicy();
await configureCezar({ policy });
console.log('Setup complete. New installations have all providers disabled. Existing approvals are preserved.');
console.log('Sign in with your own CLI accounts, configure included models as described in README.md, then run npm start.');
