import { spawn, spawnSync } from 'node:child_process';
import { openSync, closeSync, readFileSync, writeFileSync, unlinkSync, readdirSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';

// A deliberately small environment: no API keys, cloud credentials, endpoint overrides,
// NODE_OPTIONS, shell startup files, nested-agent markers, or inherited provider configuration.
export function subscriptionEnv(source = process.env) {
  const env = {};
  for (const key of ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (source[key]) env[key] = source[key];
  }
  env.NO_COLOR = '1';
  return env;
}

export function command(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 15000,
    maxBuffer: 16 * 1024 * 1024, env: subscriptionEnv(), ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} failed (${result.status}): ${(result.stderr || '').slice(-1200)}`);
  return result.stdout;
}

export function identity(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z') return null;
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${fields[19]}`;
  } catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; throw error; }
}

export function groupAlive(pgid) {
  // Ignore reaped-but-not-collected zombies. Linux is the supported platform.
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(fields[2]) === pgid && fields[0] !== 'Z') return true;
    } catch (error) { if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error; }
  }
  return false;
}

export function lock(root, { recovery = false } = {}) {
  if (!recovery && existsSync(join(root, 'recovery.lock'))) throw new Error('Recovery is in progress.');
  const path = join(root, 'worker.lock');
  const owner = { pid: process.pid, identity: identity(process.pid) };
  try {
    const fd = openSync(path, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(owner)); } finally { closeSync(fd); }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Controller is locked. Use doctor; if its worker has died, use recover --confirm-workers-stopped.');
  }
  return () => unlinkSync(path);
}

export function unlockDead(root) {
  const path = join(root, 'worker.lock');
  let owner;
  try { owner = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw new Error('Unreadable worker lock; inspect it manually before recovery.'); }
  if (identity(owner.pid) === owner.identity) throw new Error('Controller worker is still alive; stop it before recovery.');
  unlinkSync(path);
}

export async function runProcess(spec, { cwd, log, input = '', signal, timeoutMs = 1800000, onStart = () => {} }) {
  if (signal?.aborted) return { code: null, interrupted: true, output: '', signal: 'ABORT' };
  const fd = openSync(log, 'a', 0o600);
  let child;
  let timer;
  let interrupted = false;
  let timedOut = false;
  let tail = '';
  let killer;
  let errorText;
  const stop = () => {
    interrupted = true;
    if (!child?.pid) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    killer ??= setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') errorText = error.message; }
    }, 1500);
  };
  try {
    child = spawn(spec.file, spec.args, { cwd, env: spec.env ?? subscriptionEnv(),
      detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = new Promise(resolve => {
      child.once('error', error => { errorText = error.message; });
      child.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }));
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      writeFileSync(fd, chunk);
      tail = (tail + chunk.toString()).slice(-131072);
    });
    child.stdin.on('error', () => {}); // A provider may reject flags and exit before reading stdin.
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    try { onStart({ pid: child.pid ?? null, identity: child.pid ? identity(child.pid) : null }); }
    catch (error) { stop(); await exit; throw error; }
    child.stdin.end(input);
    const result = await exit;
    // Shell descendants can outlive the CLI. Never hand a workspace over until they stop.
    if (child.pid && groupAlive(child.pid)) {
      stop();
      for (let i = 0; i < 40 && groupAlive(child.pid); i++) await delay(100);
      if (groupAlive(child.pid)) throw new Error(`Worker group ${child.pid} is still alive; handoff refused.`);
    }
    return { ...result, interrupted, timedOut, output: tail, error: errorText };
  } finally {
    clearTimeout(timer);
    clearTimeout(killer);
    signal?.removeEventListener('abort', stop);
    closeSync(fd);
  }
}
