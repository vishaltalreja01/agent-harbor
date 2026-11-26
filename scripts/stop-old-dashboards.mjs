import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { projectRoot } from '../src/cezar-policy.mjs';
try {
  const state = await (await fetch('http://127.0.0.1:4310/api/state', { signal: AbortSignal.timeout(1500) })).json();
  if (state.active || state.tasks?.some(t => ['running', 'verifying'].includes(t.status))) throw new Error('The old controller has active work. Stop it before migration.');
} catch (error) {
  if (/active work/.test(error.message)) throw error;
  // The old dashboard may already be stopped.
}
for (const pid of readdirSync('/proc')) {
  if (!/^\d+$/.test(pid)) continue;
  try {
    if (readlinkSync(`/proc/${pid}/cwd`) !== projectRoot) continue;
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    const oldDashboard = args[1] === 'src/server.mjs';
    const mockPreview = args[1]?.endsWith('/scripts/preview-cezar.mjs') || args[1] === 'scripts/preview-cezar.mjs' ||
      args.some(a => a === `${projectRoot}/.tools/cezar-preview/project`);
    if (!oldDashboard && !mockPreview) continue;
    process.kill(Number(pid), 'SIGTERM');
    console.log(`Stopped ${oldDashboard ? 'retired custom dashboard' : 'isolated mock preview'} (${pid}).`);
  } catch (error) { if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error; }
}
