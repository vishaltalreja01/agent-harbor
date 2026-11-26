import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot, cezarRoot } from '../src/cezar-policy.mjs';
const path = join(process.env.HOME, '.config/systemd/user/cezar-local.service');
const quote = value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
mkdirSync(dirname(path), { recursive: true });
const stablePath = [join(process.env.HOME, '.local/bin'), dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin'].join(':');
const directory = projectRoot.replaceAll('%', '%%').replaceAll(' ', '\\x20');
const unit = `[Unit]\nDescription=Cezar local subscription coding platform\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nWorkingDirectory=${directory}\nExecStart=${quote(process.execPath)} ${quote(join(projectRoot, 'scripts/start-cezar.mjs'))}\nEnvironment=${quote('PATH=' + stablePath)}\nRestart=on-failure\nRestartSec=5\nKillMode=control-group\nTimeoutStopSec=30\nUMask=0077\n\n[Install]\nWantedBy=default.target\n`;
writeFileSync(path, unit, { mode: 0o600 });
// Replace only our foreground launcher, and only after confirming it owns no active work.
const pidPath = join(cezarRoot, 'server-process.json');
if (existsSync(pidPath)) {
  const { launcher } = JSON.parse(readFileSync(pidPath, 'utf8'));
  let args;
  try { args = readFileSync(`/proc/${launcher}/cmdline`, 'utf8').split('\0'); } catch {}
  if (args?.some(a => a === 'scripts/start-cezar.mjs' || a === join(projectRoot, 'scripts/start-cezar.mjs'))) {
    const base = 'http://127.0.0.1:4321';
    const projectsResponse = await fetch(base + '/api/v1/projects', { signal: AbortSignal.timeout(3000) });
    if (!projectsResponse.ok) throw new Error('Cannot verify idle server. Stop Cezar manually before installation.');
    const projects = (await projectsResponse.json()).projects;
    for (const project of projects) {
      const response = await fetch(`${base}/api/v1/p/${encodeURIComponent(project.id)}/runs`);
      if (!response.ok) throw new Error('Cannot verify task state; stop Cezar manually.');
      const tasks = await response.json();
      if (!Array.isArray(tasks) || tasks.some(t => t.status === 'running')) throw new Error('Cezar has active work. Install the service after it finishes.');
    }
    process.kill(launcher, 'SIGTERM');
    for (let i = 0; i < 100; i++) {
      try { process.kill(launcher, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}
const validation = spawnSync('systemd-analyze', ['--user', 'verify', path], { stdio: 'inherit' });
if (validation.error || validation.status !== 0) throw new Error('The service unit failed systemd validation.');
for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', 'cezar-local.service'], ['--user', 'is-active', 'cezar-local.service']]) {
  const result = spawnSync('systemctl', args, { stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || `systemctl ${args.join(' ')} failed.`);
}
console.log(`Installed and started ${path}\nDashboard: http://127.0.0.1:4321\nLogs: journalctl --user -u cezar-local -f`);
