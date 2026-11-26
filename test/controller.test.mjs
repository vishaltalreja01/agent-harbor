import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store.mjs';
import { Controller, createTask } from '../src/controller.mjs';
import { checkpoint, ensureWorkspace, git } from '../src/git.mjs';
import { lock, identity, groupAlive, subscriptionEnv } from '../src/process.mjs';
import { buildCommand, classifyResult, parseAuth } from '../src/providers.mjs';
import { fixtureRoot, initRepo, fixtureAdapter } from './helpers.mjs';

function setup(t, modes = { claude: 'quota', codex: 'finish' }, options = {}) {
  const root = fixtureRoot();
  const store = new Store(join(root, 'state'));
  const repo = initRepo(root);
  const adapters = Object.fromEntries(Object.entries(modes).map(([p, mode]) => [p, fixtureAdapter(mode)]));
  for (const id of Object.keys(modes)) store.saveProvider({ id, enabled: true, billingConfirmed: true, model: 'fixture' });
  const controller = new Controller(store, { adapters, ...options });
  const task = createTask(store, { repo, prompt: 'Implement the fixture task' });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, repo, task, controller, root };
}

test('quota handoff preserves untracked changes, leaves source untouched, and requires review', async t => {
  const { store, task, controller, repo } = setup(t);
  const result = await controller.run(task.id);
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(result.attempts.map(a => a.outcome), ['quota', 'success']);
  assert.match(readFileSync(join(result.workspace, 'result.txt'), 'utf8'), /first agent.*\nsecond agent/s);
  assert.equal(existsSync(join(repo, 'progress.txt')), false);
  assert.equal(git(repo, ['status', '--porcelain']).trim(), '');
  const saved = result.checkpoints.find(c => c.reason === 'after:claude:quota');
  assert.match(readFileSync(join(saved.dir, 'untracked/progress.txt'), 'utf8'), /first agent/);
  assert.ok(store.provider('claude').cooldownUntil > Date.now());
  assert.ok(store.events(task.id).some(e => e.type === 'task.handoff'));
  await assert.rejects(controller.run(task.id), /needs_review/);
});

test('all exhausted providers leave the task queued without a retry loop', async t => {
  const { controller, task, store } = setup(t, { claude: 'quota', codex: 'quota' });
  const result = await controller.run(task.id);
  assert.equal(result.status, 'queued');
  assert.equal(result.attempts.length, 2);
  await controller.run(task.id);
  assert.equal(store.get(task.id).attempts.length, 2);
});

test('cooldown expiry permits a new explicitly requested attempt', async t => {
  let now = Date.now();
  const { controller, task, store } = setup(t, { claude: 'quota', codex: 'quota' }, { now: () => now });
  await controller.run(task.id);
  now += 3600001;
  await controller.run(task.id);
  assert.equal(store.get(task.id).attempts.length, 4);
});

test('unconfigured providers never launch a process', async t => {
  const { controller, task, store } = setup(t);
  for (const id of ['claude', 'codex']) store.saveProvider({ id, enabled: false });
  assert.equal((await controller.run(task.id)).status, 'queued');
  assert.equal(store.get(task.id).attempts.length, 0);
});

test('unconfirmed subscription authentication skips a provider', async t => {
  const { controller, task } = setup(t, { claude: 'success', codex: 'success' });
  controller.adapters.claude.preflight = () => ({ ok: false, reason: 'login_required' });
  const result = await controller.run(task.id);
  assert.deepEqual(result.attempts.map(a => a.provider), ['codex']);
});

test('network errors stop without replaying the task on a second provider', async t => {
  const { controller, task } = setup(t, { claude: 'network', codex: 'success' });
  const result = await controller.run(task.id);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.attempts.map(a => a.outcome), ['network']);
});

test('zero exit without a completion event is not accepted', async t => {
  const { controller, task } = setup(t, { claude: 'invalid', codex: 'success' });
  const result = await controller.run(task.id);
  assert.equal(result.status, 'blocked');
  assert.equal(result.attempts[0].outcome, 'protocol_error');
});

test('timeout stops the worker and blocks automatic handoff', async t => {
  const { controller, task } = setup(t, { claude: 'hang', codex: 'success' }, { timeoutMs: 300 });
  const result = await controller.run(task.id);
  assert.equal(result.status, 'blocked');
  assert.equal(result.attempts[0].outcome, 'timeout');
  assert.equal(groupAlive(result.attempts[0].pid), false);
});

test('abort stops the process group and checkpoints partial work', async t => {
  const { controller, task, store } = setup(t, { claude: 'hang', codex: 'success' });
  const abort = new AbortController();
  const pending = controller.run(task.id, { signal: abort.signal });
  for (let i = 0; i < 100; i++) {
    const workspace = store.get(task.id).workspace;
    if (workspace && existsSync(join(workspace, 'started.txt'))) break;
    await delay(20);
  }
  abort.abort();
  const result = await pending;
  assert.equal(result.status, 'interrupted');
  assert.equal(result.attempts.length, 1);
  assert.equal(groupAlive(result.attempts[0].pid), false);
  assert.ok(result.checkpoints.at(-1).untracked.some(f => f.path === 'started.txt'));
});

test('a surviving descendant is terminated before releasing the workspace', async t => {
  const { controller, task } = setup(t, { claude: 'descendant', codex: 'success' });
  const result = await controller.run(task.id);
  assert.equal(groupAlive(result.attempts[0].pid), false);
  assert.equal(result.status, 'interrupted');
});

test('another controller cannot acquire a live worker lock', async t => {
  const { controller, task, store } = setup(t);
  const release = lock(store.root);
  try {
    await assert.rejects(controller.run(task.id), /locked/);
    assert.throws(() => controller.recover(true), /still alive/);
  } finally { release(); }
});

test('crash recovery requires confirmation, preserves files, and never auto-resumes', async t => {
  const { controller, task, store } = setup(t);
  ensureWorkspace(store, task);
  writeFileSync(join(task.workspace, 'partial.txt'), 'saved before crash');
  task.status = 'running';
  task.attempts.push({ provider: 'claude', outcome: 'starting' });
  store.save(task, 'test.crash');
  writeFileSync(join(store.root, 'worker.lock'), JSON.stringify({ pid: 2147483647, identity: 'dead' }));
  assert.throws(() => controller.recover(), /confirm-workers-stopped/);
  assert.deepEqual(controller.recover(true), [task.id]);
  const recovered = store.get(task.id);
  assert.equal(recovered.status, 'interrupted');
  assert.equal(recovered.attempts[0].outcome, 'interrupted');
  assert.equal(readFileSync(join(recovered.checkpoints.at(-1).dir, 'untracked/partial.txt'), 'utf8'), 'saved before crash');
});

test('an orphaned active task prevents dispatch of any other task', async t => {
  const { controller, task, store, repo } = setup(t);
  task.status = 'running'; store.save(task, 'test.orphan');
  const other = createTask(store, { repo, prompt: 'another task' });
  await assert.rejects(controller.run(other.id), /Unrecovered/);
});

test('checkpoint captures staged and binary modifications plus symlink metadata', t => {
  const { store, task } = setup(t);
  ensureWorkspace(store, task);
  writeFileSync(join(task.workspace, 'binary.bin'), Buffer.from([0, 1, 2]));
  git(task.workspace, ['add', 'binary.bin']);
  symlinkSync('/etc/passwd', join(task.workspace, 'external-link'));
  const saved = checkpoint(store, task, 'test');
  assert.match(readFileSync(join(saved.dir, 'changes.patch'), 'utf8'), /GIT binary patch/);
  assert.deepEqual(saved.untracked, [{ path: 'external-link', link: '/etc/passwd' }]);
  assert.equal(existsSync(join(saved.dir, 'untracked/external-link')), false);
});

test('dirty source repository is rejected instead of silently losing changes', t => {
  const { store, repo } = setup(t);
  writeFileSync(join(repo, 'dirty.txt'), 'keep me');
  assert.throws(() => createTask(store, { repo, prompt: 'work' }), /uncommitted/);
});

test('verification executes the supplied command and still leaves acceptance to a human', async t => {
  const { controller, task, store } = setup(t);
  await controller.run(task.id);
  let result = await controller.verify(task.id, [process.execPath, '-e', 'process.exit(1)']);
  assert.equal(result.verification.outcome, 'failed');
  result = await controller.verify(task.id, [process.execPath, '-e',
    'if(!require("node:fs").existsSync("result.txt"))process.exit(1)']);
  assert.equal(result.verification.outcome, 'passed');
  assert.equal(result.status, 'needs_review');
  assert.ok(store.events(task.id).some(e => e.type === 'verification.finished' && e.outcome === 'passed'));
});

test('SQLite task and event history survives reopening', t => {
  const root = fixtureRoot();
  let store = new Store(root);
  const task = store.create({ prompt: 'durable' });
  store.close();
  store = new Store(root);
  assert.equal(store.get(task.id).prompt, 'durable');
  assert.equal(store.events(task.id)[0].type, 'task.created');
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test('child environment excludes paid credentials and executable startup overrides', () => {
  const env = subscriptionEnv({ HOME: '/home/test', PATH: '/bin', OPENAI_API_KEY: 'secret',
    ANTHROPIC_API_KEY: 'secret', AWS_PROFILE: 'production', GOOGLE_APPLICATION_CREDENTIALS: 'key.json',
    CODEX_HOME: '/custom', NODE_OPTIONS: '--require malicious', BASH_ENV: '/tmp/startup' });
  assert.deepEqual(env, { HOME: '/home/test', PATH: '/bin', NO_COLOR: '1' });
});

test('provider commands force subscription authentication without bypassing sandbox', () => {
  const codex = buildCommand('codex', 'included-model');
  assert.ok(codex.args.includes('forced_login_method="chatgpt"'));
  assert.ok(codex.args.includes('--ignore-user-config'));
  assert.ok(codex.args.includes('workspace-write'));
  assert.ok(!codex.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  const claude = buildCommand('claude', 'included-model');
  assert.ok(claude.args.includes('--restricted'));
  assert.match(claude.args.join(' '), /forceLoginMethod/);
  assert.ok(!claude.args.includes('--dangerously-skip-permissions'));
  assert.throws(() => buildCommand('codex', '--api-key'), /explicit included/);
});

test('API-key, ambiguous, and malformed auth status fail closed', () => {
  assert.equal(parseAuth('codex', 'Logged in using ChatGPT').ok, true);
  assert.equal(parseAuth('codex', 'Logged in using an API key').ok, false);
  assert.equal(parseAuth('claude', JSON.stringify({ loggedIn: true, authMethod: 'claude.ai',
    apiProvider: 'firstParty', subscriptionType: 'max' })).ok, true);
  assert.equal(parseAuth('claude', JSON.stringify({ loggedIn: true, authMethod: 'api_key' })).ok, false);
  assert.equal(parseAuth('claude', '').ok, false);
});

test('only genuine errors cause quota handoff; permission denials are not success', () => {
  assert.equal(classifyResult({ code: 0, output: '{"type":"item.completed","text":"usage limit reached"}\n{"type":"turn.completed"}' }).kind, 'success');
  assert.equal(classifyResult({ code: 0, output: '{"type":"result","subtype":"success","permission_denials":[{}]}' }).kind, 'permission');
  assert.equal(classifyResult({ code: 1, output: '{"type":"turn.failed","error":{"message":"too many requests"}}' }).kind, 'rate_limit');
});

test('Linux process identity is available for the running controller', () => {
  assert.match(identity(process.pid), /^[a-f0-9-]+:\d+$/);
  assert.equal(identity(2147483647), null);
});
