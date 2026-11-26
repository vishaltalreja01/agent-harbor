import { mkdirSync, writeFileSync, lstatSync, readlinkSync, cpSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { command } from './process.mjs';

export function git(repo, args) {
  return command('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'core.pager=cat', '-C', repo, ...args]);
}

export function prepareRepository(repo) {
  const root = git(resolve(repo), ['rev-parse', '--show-toplevel']).trim();
  const head = git(root, ['rev-parse', '--verify', 'HEAD']).trim();
  if (git(root, ['status', '--porcelain']).trim()) {
    throw new Error('Source repository has uncommitted changes. Commit or stash them before creating a task.');
  }
  if (git(root, ['ls-files', '--stage']).split('\n').some(line => line.startsWith('160000 '))) {
    throw new Error('Submodules are not supported in this first version.');
  }
  return { repo: root, base: head };
}

export function ensureWorkspace(store, task) {
  if (task.workspace) {
    if (git(task.workspace, ['rev-parse', '--show-toplevel']).trim() !== task.workspace)
      throw new Error('Task workspace is no longer a valid Git worktree.');
    return;
  }
  task.workspace = join(store.root, 'workspaces', task.id);
  task.branch = `agent-control/${task.id}`;
  mkdirSync(dirname(task.workspace), { recursive: true, mode: 0o700 });
  store.save(task, 'workspace.creating');
  git(task.repo, ['worktree', 'add', '-b', task.branch, task.workspace, task.base]);
  store.save(task, 'workspace.ready');
}

export function checkpoint(store, task, reason) {
  const dir = join(store.root, 'artifacts', task.id, `checkpoint-${randomUUID()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const head = git(task.workspace, ['rev-parse', 'HEAD']).trim();
  const status = git(task.workspace, ['status', '--porcelain=v1', '-z']);
  // Capture final worktree state relative to HEAD, including staged changes and binary patches.
  const patch = git(task.workspace, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--']);
  writeFileSync(join(dir, 'changes.patch'), patch, { mode: 0o600 });
  const untracked = git(task.workspace, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const manifest = [];
  for (const path of untracked) {
    const from = join(task.workspace, path);
    const to = join(dir, 'untracked', path);
    const stat = lstatSync(from);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    if (stat.isSymbolicLink()) {
      // Record links as metadata, never follow them into host secrets.
      manifest.push({ path, link: readlinkSync(from) });
    } else if (stat.isFile()) {
      cpSync(from, to, { dereference: false });
      manifest.push({ path, bytes: stat.size });
    } else throw new Error(`Unsupported untracked file type: ${path}`);
  }
  const info = { at: new Date().toISOString(), dir, reason, head, status, untracked: manifest };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(info, null, 2), { mode: 0o600 });
  task.checkpoints.push(info);
  store.save(task, 'workspace.checkpoint', { dir, reason });
  return info;
}

export function handoff(task) {
  const last = task.checkpoints.at(-1);
  const attempts = task.attempts.map(a => ({ provider: a.provider, outcome: a.outcome,
    session: a.session, log: a.log }));
  return `You are working in an isolated task worktree.\nTask: ${task.prompt}\n\n` +
    `Acceptance criteria: ${task.acceptance || 'Present the changes and verification evidence for human review.'}\n\n` +
    `Base commit: ${task.base}\nPrevious attempts: ${JSON.stringify(attempts)}\n` +
    (last ? `Latest checkpoint: ${last.dir}\nChanged files (Git status): ${JSON.stringify(last.status)}\n` : '') +
    `Inspect the current files and Git diff before changing anything. Preserve previous useful work. ` +
    `Do not commit, merge, push, deploy, purchase credits, change billing/authentication, run other AI tools, ` +
    `or access production credentials. Do not repeat external actions whose outcome is uncertain. ` +
    `Finish with a concise summary of changes, verification performed, and remaining work.\n`;
}
