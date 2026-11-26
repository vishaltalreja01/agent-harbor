import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lock, unlockDead, groupAlive, runProcess, subscriptionEnv } from './process.mjs';
import { prepareRepository, ensureWorkspace, checkpoint, handoff, git } from './git.mjs';
import { liveAdapters, validateProvider } from './providers.mjs';

export function createTask(store, { repo, prompt, acceptance = '', providers = ['claude', 'codex', 'cursor', 'gemini'] }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A task prompt is required.');
  if (!providers.length || new Set(providers).size !== providers.length) throw new Error('Specify distinct providers.');
  providers.forEach(validateProvider);
  return store.create({ ...prepareRepository(repo), prompt, acceptance, providers });
}

export class Controller {
  constructor(store, { adapters = liveAdapters, now = () => Date.now(), timeoutMs = 1800000 } = {}) {
    this.store = store;
    this.adapters = adapters;
    this.now = now;
    this.timeoutMs = timeoutMs;
  }
  async run(id, { signal } = {}) {
    const release = lock(this.store.root);
    try {
      const task = this.store.get(id);
      if (!['queued', 'blocked', 'interrupted'].includes(task.status))
        throw new Error(`Task is ${task.status}; it cannot be run. Use recover for an interrupted worker.`);
      if (this.store.list().some(t => ['running', 'verifying'].includes(t.status)))
        throw new Error('Unrecovered execution exists. Use recover --confirm-workers-stopped before running any task.');
      ensureWorkspace(this.store, task);
      for (const name of task.providers) {
        if (signal?.aborted) { task.status = 'interrupted'; return this.store.save(task, 'task.interrupted'); }
        const provider = this.store.provider(name);
        if (!provider.enabled || !provider.billingConfirmed || !provider.model) {
          this.store.save(task, 'provider.skipped', { provider: name, reason: 'not_configured' }); continue;
        }
        if (provider.cooldownUntil > this.now()) {
          this.store.save(task, 'provider.skipped', { provider: name, reason: 'cooldown', until: provider.cooldownUntil }); continue;
        }
        const adapter = this.adapters[name];
        const auth = adapter.preflight();
        if (!auth.ok) { this.store.save(task, 'provider.skipped', { provider: name, reason: auth.reason }); continue; }
        const spec = adapter.command(provider.model);
        // Checkpoint BEFORE launch as well: an agent need not survive to produce a handoff.
        checkpoint(this.store, task, `before:${name}`);
        const dir = join(this.store.root, 'artifacts', task.id, randomUUID());
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const input = handoff(task);
        writeFileSync(join(dir, 'input.txt'), input, { mode: 0o600 });
        const attempt = { id: randomUUID(), provider: name, model: provider.model,
          startedAt: new Date(this.now()).toISOString(), log: join(dir, 'output.log'), outcome: 'starting' };
        task.attempts.push(attempt);
        task.status = 'running';
        this.store.save(task, 'attempt.starting', { provider: name });
        let result;
        try {
          result = await runProcess(spec, { cwd: task.workspace, log: attempt.log, input,
            signal, timeoutMs: this.timeoutMs, onStart: process => {
              Object.assign(attempt, process, { outcome: 'running' });
              this.store.save(task, 'attempt.started', { provider: name, pid: process.pid });
            } });
        } catch (error) {
          // Remain in running state. Recovery must establish that the workspace has no writer.
          this.store.save(task, 'attempt.recovery_required', { message: error.message });
          throw error;
        }
        const outcome = adapter.classify(result);
        Object.assign(attempt, { outcome: outcome.kind, session: outcome.session,
          exitCode: result.code, finishedAt: new Date(this.now()).toISOString() });
        checkpoint(this.store, task, `after:${name}:${outcome.kind}`);
        this.store.save(task, 'attempt.finished', { provider: name, outcome: outcome.kind });
        if (outcome.kind === 'success') {
          task.status = 'needs_review';
          return this.store.save(task, 'task.needs_review');
        }
        if (['quota', 'rate_limit'].includes(outcome.kind)) {
          // Conservative defaults. These are estimates, not claimed provider reset times.
          provider.cooldownUntil = this.now() + (outcome.kind === 'quota' ? 3600000 : 60000);
          provider.lastFailure = outcome.kind;
          this.store.saveProvider(provider);
          task.status = 'queued';
          this.store.save(task, 'task.handoff', { from: name, reason: outcome.kind });
          continue;
        }
        task.status = outcome.kind === 'interrupted' ? 'interrupted' : 'blocked';
        // Network/timeout/unknown failures could follow external side effects: don't replay automatically.
        return this.store.save(task, 'task.stopped', { reason: outcome.kind });
      }
      task.status = 'queued';
      return this.store.save(task, 'task.waiting', { reason: 'no_eligible_provider' });
    } finally { release(); }
  }
  recover(confirmed = false) {
    if (!confirmed) throw new Error('Recovery requires --confirm-workers-stopped after checking orphan processes.');
    // Recovery is serialized separately, including stale-lock inspection/removal.
    const recoverRelease = lockRecovery(this.store.root);
    try {
      for (const task of this.store.list()) {
        if (!['running', 'verifying'].includes(task.status)) continue;
        const active = task.attempts.at(-1);
        if (active?.pid && groupAlive(active.pid)) throw new Error(`Worker group ${active.pid} is alive; stop it first.`);
        if (task.verification?.pid && groupAlive(task.verification.pid)) throw new Error('Verification process group is still alive.');
      }
      unlockDead(this.store.root);
      const release = lock(this.store.root, { recovery: true });
      try {
        const recovered = [];
        for (const task of this.store.list()) {
          if (!['running', 'verifying'].includes(task.status)) continue;
          if (task.workspace) checkpoint(this.store, task, 'recovered-after-worker-loss');
          task.status = 'interrupted';
          const active = task.attempts.at(-1);
          if (active && ['starting', 'running'].includes(active.outcome)) active.outcome = 'interrupted';
          this.store.save(task, 'task.recovered');
          recovered.push(task.id);
        }
        return recovered;
      } finally { release(); }
    } finally { recoverRelease(); }
  }
  async verify(id, argv, { signal } = {}) {
    if (!Array.isArray(argv) || !argv.length || argv.some(a => typeof a !== 'string'))
      throw new Error('Supply an explicit verification command after --.');
    const release = lock(this.store.root);
    try {
      const task = this.store.get(id);
      if (task.status !== 'needs_review') throw new Error('Only needs_review tasks can be verified.');
      if (this.store.list().some(t => ['running', 'verifying'].includes(t.status))) throw new Error('Recover interrupted executions first.');
      const before = checkpoint(this.store, task, 'before:verification');
      const log = join(before.dir, 'verification.log');
      task.status = 'verifying';
      task.verification = { argv, log, startedAt: new Date().toISOString(), outcome: 'starting' };
      this.store.save(task, 'verification.starting');
      const result = await runProcess({ file: argv[0], args: argv.slice(1), env: subscriptionEnv() }, {
        cwd: task.workspace, log, signal, timeoutMs: this.timeoutMs,
        onStart: process => { Object.assign(task.verification, process); this.store.save(task, 'verification.started'); },
      });
      const after = checkpoint(this.store, task, 'after:verification');
      task.verification.exitCode = result.code;
      task.verification.outcome = result.code === 0 && !result.interrupted && !result.error ? 'passed' : 'failed';
      task.verification.head = after.head;
      task.verification.patch = git(task.workspace, ['diff', '--binary', '--no-ext-diff', '--no-textconv', task.base, '--']);
      task.status = 'needs_review';
      // Passing one command is evidence, not automatic acceptance or a merge.
      return this.store.save(task, 'verification.finished', { outcome: task.verification.outcome });
    } finally { release(); }
  }
}

// Unlike the worker lock, never auto-remove a concurrent recovery lock.
import { openSync, closeSync, unlinkSync } from 'node:fs';
function lockRecovery(root) {
  const path = join(root, 'recovery.lock');
  const fd = openSync(path, 'wx', 0o600);
  closeSync(fd);
  return () => unlinkSync(path);
}
