import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executable } from '../src/providers.mjs';
import { subscriptionEnv } from '../src/process.mjs';
const env = { ...subscriptionEnv(),
  GEMINI_CLI_SYSTEM_SETTINGS_PATH: fileURLToPath(new URL('../config/gemini-settings.json', import.meta.url)),
};
if (process.argv.includes('--manual')) env.NO_BROWSER = 'true';
console.log('Gemini Google login only. Choose your existing Google account; no API key or paid fallback is configured.');
const child = spawn(executable('gemini'), ['--approval-mode', 'plan'], { env, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', code => { process.exitCode = code ?? 0; });
