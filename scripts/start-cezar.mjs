import { spawn } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializePolicy, configureCezar, cezarRoot, cezarPackage, projectRoot, providerEnvironment, syncFallbacks, readPolicy } from '../src/cezar-policy.mjs';
import { subscriptionEnv } from '../src/process.mjs';
import { applyCezarCompatibility } from '../src/cezar-compatibility.mjs';
import { googleStatusFile, cachedGoogleStatus, probeGoogleLogin } from '../src/gemini-google.mjs';
import { atomicJson } from '../src/cezar-policy.mjs';
applyCezarCompatibility();
const policy = initializePolicy();
if (policy.providers.gemini?.enabled && !cachedGoogleStatus()) atomicJson(googleStatusFile, await probeGoogleLogin());
await configureCezar({ policy });
const guard = fileURLToPath(new URL('./cezar-publication-guard.mjs', import.meta.url));
const wrappers = providerEnvironment(policy);
const child = spawn(process.execPath, ['--import', guard, join(cezarPackage, 'dist/index.js'),
  '--repo', projectRoot, '--port', '4321', '--bind-host', '127.0.0.1', '--no-open'], {
  cwd: projectRoot,
  env: { ...subscriptionEnv(), ...wrappers, CEZ_HOME: cezarRoot, CEZ_AUTONAME: '0', CEZ_TITLE_UPDATES: '0',
    CEZ_GEMINI_GOOGLE_STATUS_FILE: googleStatusFile,
    CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_REVIEW_GATE: '1', CEZ_CODEX_NETWORK: '0',
    CEZ_AUTOMATIONS: '1', CEZ_UPDATE_CHANNEL: 'development', CEZ_ENV_PASSTHROUGH: 'CEZ_HOME' },
  stdio: 'inherit',
});
// New projects inherit the approved fallback list without overwriting existing UI choices.
let syncing = false;
const timer = setInterval(async () => {
  if (syncing) return;
  syncing = true;
  try { await syncFallbacks(readPolicy()); } catch (error) { console.error(`Fallback configuration: ${error.message}`); }
  finally { syncing = false; }
}, 10000);
const pidFile = join(cezarRoot, 'server-process.json');
if (child.pid) writeFileSync(pidFile, JSON.stringify({ launcher: process.pid, child: child.pid }), { mode: 0o600 });
console.log('Cezar production workspace: http://127.0.0.1:4321 — subscription-only; publishing blocked.');
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', code => { clearInterval(timer); try { unlinkSync(pidFile); } catch {} process.exitCode = code ?? 0; });
