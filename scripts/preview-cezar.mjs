// Isolated evaluation only: every coding-agent backend uses Cezar's built-in mocks.
import { mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { subscriptionEnv } from '../src/process.mjs';
const root = fileURLToPath(new URL('../.tools/cezar-preview/', import.meta.url));
const bin = fileURLToPath(new URL('../.tools/cezar/node_modules/.bin/cezar', import.meta.url));
if (!existsSync(bin)) throw new Error('Install Cezar locally first: npm install --prefix .tools/cezar --ignore-scripts @open-mercato/cezar');
mkdirSync(`${root}/project`, { recursive: true, mode: 0o700 });
console.log('Cezar evaluation: simulated agents only. No real projects, provider calls, pushes, or PRs.');
const child = spawn(bin, ['--repo', `${root}/project`, '--port', '4321', '--bind-host', '127.0.0.1', '--no-open'], {
  env: { ...subscriptionEnv(), CEZ_HOME: `${root}/state`, CEZ_DRY_RUN: '1',
    CEZ_AUTONAME: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_TELEMETRY: '0' }, stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 0; });
