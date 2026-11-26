import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertExecution, atomicJson, readPolicy, cezarPackage, syncFallbacks, installWorkflow } from '../src/cezar-policy.mjs';
import { bridgeArgs, bridgeEnv, codexRequest } from '../scripts/provider-bridge.mjs';
import { blockedRoute, blockedCommand } from '../scripts/cezar-publication-guard.mjs';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { projectRoot } from '../src/cezar-policy.mjs';
import { subscriptionEnv } from '../src/process.mjs';
import { initRepo } from './helpers.mjs';

const policy = { version: 1, publish: false, providers: {
  claude: { enabled: true, billingConfirmed: true, model: 'opus' },
  codex: { enabled: true, billingConfirmed: true, model: 'gpt-6.1-sol' },
  cursor: { enabled: false, billingConfirmed: false, model: null },
  gemini: { enabled: false, billingConfirmed: false, model: null },
} };
test('publication guard preserves Node async command result shape used by Cezar discovery', async () => {
  const result = await promisify(execFile)(process.execPath, ['-e', 'process.stdout.write("metadata")']);
  assert.equal(result.stdout, 'metadata');
  assert.equal(result.stderr, '');
  await assert.rejects(promisify(execFile)('gh', ['pr', 'create']), /Publishing is disabled/);
});
test('Cezar policy accepts only the approved subscription model', () => {
  assert.equal(assertExecution(policy, 'claude', 'opus').model, 'opus');
  assert.throws(() => assertExecution(policy, 'claude', 'unapproved'), /not the approved/);
  assert.throws(() => assertExecution(policy, 'cursor', 'auto'), /disabled/);
});
test('Google account quota mode is separate from a user billing confirmation and never permits other providers', () => {
  const config = structuredClone(policy);
  config.providers.gemini = { enabled: true, model: 'auto', billingConfirmed: false,
    authMode: 'google-oauth-only', spendingMode: 'google-account-quota' };
  assert.equal(assertExecution(config, 'gemini', 'auto').model, 'auto');
  assert.throws(() => assertExecution(config, 'gemini', 'unapproved-model'), /not the approved/);
  config.providers.cursor = { ...config.providers.gemini };
  assert.throws(() => assertExecution(config, 'cursor', 'auto'), /disabled/);
});
test('policy storage fails closed if publication is enabled or metadata is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'cezar-policy-'));
  try {
    const path = join(root, 'policy.json');
    atomicJson(path, policy);
    assert.equal(readPolicy(path).providers.claude.model, 'opus');
    atomicJson(path, { ...policy, publish: true });
    assert.throws(() => readPolicy(path), /Invalid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('native Cezar workflow publications and direct Git pushes are refused', () => {
  for (const route of ['/api/v1/p/example/runs/123/pr', '/api/git/push', '/api/projects/a/publish', '/api/runs/a/merge'])
    assert.equal(blockedRoute('POST', route), true);
  assert.equal(blockedRoute('GET', '/api/v1/github/prs'), false);
  assert.equal(blockedRoute('POST', '/api/v1/p/example/runs'), false);
  assert.equal(blockedCommand('/usr/bin/git', ['-C', '/tmp/test', 'push', 'origin', 'HEAD']), true);
  assert.equal(blockedCommand('gh', ['pr', 'create', '--draft']), true);
  assert.equal(blockedCommand('gh', ['pr', 'list']), false);
  assert.equal(blockedCommand('git', ['diff', '--stat']), false);
});
test('bridges remove bypass flags and exclude paid credentials', () => {
  const claude = bridgeArgs('claude', ['-p', '--dangerously-skip-permissions', '--model', 'opus'], 'opus');
  assert.ok(!claude.includes('--dangerously-skip-permissions'));
  assert.ok(claude.includes('--restricted'));
  const settings = JSON.parse(claude[claude.indexOf('--settings') + 1]);
  assert.equal(settings.forceLoginMethod, 'claudeai');
  const cursor = bridgeArgs('cursor', ['-p', '--force', '--model', 'auto'], 'auto');
  assert.ok(!cursor.includes('--force'));
  assert.ok(cursor.includes('enabled'));
  assert.throws(() => bridgeArgs('cursor', ['--api-key', 'fake'], 'auto'), /subscription/);
  const env = bridgeEnv('codex', { HOME: '/tmp/test', OPENAI_API_KEY: 'fake', ANTHROPIC_API_KEY: 'fake', CEZ_TASK_ID: 'task', NODE_OPTIONS: 'untrusted' });
  assert.equal(env.CEZ_TASK_ID, 'task');
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
});
test('Codex app-server gates inference while allowing model discovery', () => {
  assert.equal(codexRequest(policy, { method: 'model/list', params: {} }).method, 'model/list');
  assert.equal(codexRequest(policy, { method: 'thread/start', params: {} }).params.model, 'gpt-6.1-sol');
  assert.equal(codexRequest(policy, { method: 'thread/start', params: { sandbox: 'read-only' } }).params.sandbox, 'read-only');
  assert.throws(() => codexRequest(policy, { method: 'turn/start', params: { model: 'unapproved' } }), /not the approved/);
  const turn = codexRequest(policy, { method: 'turn/start', params: {} });
  assert.equal(turn.params.sandboxPolicy.networkAccess, false);
  const disabled = structuredClone(policy); disabled.providers.codex.enabled = false;
  assert.throws(() => codexRequest(disabled, { method: 'thread/start', params: {} }), /disabled/);
});
test('native Cezar fallback policy stores approved candidates and preserves existing UI choices', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cezar-native-'));
  const previous = process.env.CEZ_HOME;
  try {
    process.env.CEZ_HOME = root;
    const repo = join(root, 'project');
    atomicJson(join(root, 'config.json'), { projects: [{ id: 'project', root: repo, name: 'Project' }] });
    await syncFallbacks(policy, { root });
    const native = JSON.parse(readFileSync(join(root, 'agent-fallback.json'), 'utf8'));
    assert.deepEqual(native.projects[repo].candidates.map(c => c.provider), ['claude', 'codex']);
    const revision = native.projects[repo].revision;
    await syncFallbacks(policy, { root });
    assert.equal(JSON.parse(readFileSync(join(root, 'agent-fallback.json'), 'utf8')).projects[repo].revision, revision);
    const { eligibleFallbackCandidates } = await import('file://' + join(cezarPackage, 'dist/workspace/agent-fallback.js'));
    const result = eligibleFallbackCandidates(native.projects[repo], new Set(['claude:default']), new Set(), null);
    assert.deepEqual(result.eligible.map(c => c.provider), ['codex']);
  } finally {
    if (previous === undefined) delete process.env.CEZ_HOME; else process.env.CEZ_HOME = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
test('role workflow is accepted by the actual installed Cezar parser and contains no publish step', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cezar-workflow-'));
  try {
    installWorkflow(root, policy);
    const { loadWorkflows } = await import('file://' + join(cezarPackage, 'dist/workflows/load.js'));
    const { workflows, issues } = await loadWorkflows(root);
    assert.deepEqual(issues, []);
    const workflow = workflows.find(w => w.name === 'subscription-development');
    assert.ok(workflow, 'Cezar must load the generated workflow');
    assert.equal(workflow.steps[0].runner, 'claude');
    assert.equal(workflow.steps[1].runner, 'codex');
    assert.equal(workflow.steps[2].onFail.max, 2);
    assert.ok(workflow.steps.at(-1).command.includes('prepare-review.mjs'));
    assert.ok(!JSON.stringify(workflow).includes('github.draft-pr'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('workflow verification refuses to invent success when no test command exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'cezar-check-'));
  try {
    const result = spawnSync(process.execPath, [join(projectRoot, 'scripts/verify-project.mjs')], {
      cwd: root, env: subscriptionEnv(), encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /No test command configured/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('workflow prepares a real local diff and PR description only after verification succeeds', () => {
  const root = mkdtempSync(join(tmpdir(), 'cezar-delivery-'));
  try {
    const repo = initRepo(root);
    const artifacts = join(root, 'artifacts'); mkdirSync(artifacts);
    atomicJson(join(repo, '.ai/cezar/verification.json'), { argv: [process.execPath, '-e', 'process.exit(0)'] });
    writeFileSync(join(repo, 'answer.txt'), 'verified fixture implementation\n');
    const env = { ...subscriptionEnv(), CEZ_ARTIFACTS_DIR: artifacts, CEZ_BASE: 'HEAD' };
    const check = spawnSync(process.execPath, [join(projectRoot, 'scripts/verify-project.mjs')], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    const prepare = spawnSync(process.execPath, [join(projectRoot, 'scripts/prepare-review.mjs')], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.match(readFileSync(join(artifacts, 'changes.patch'), 'utf8'), /verified fixture implementation/);
    assert.match(readFileSync(join(artifacts, 'pull-request.md'), 'utf8'), /Result: passed/);
    assert.match(prepare.stdout, /No push or PR operation was performed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
