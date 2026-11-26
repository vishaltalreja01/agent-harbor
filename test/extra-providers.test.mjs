import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildCommand, classifyResult, parseAuth, geminiAuth, PROVIDERS } from '../src/providers.mjs';
import { Store } from '../src/store.mjs';
import { Controller, createTask } from '../src/controller.mjs';
import { fixtureRoot, initRepo, fixtureAdapter } from './helpers.mjs';

test('Cursor accepts browser tokens and rejects ambiguous or API-key-only status', () => {
  assert.equal(parseAuth('cursor', JSON.stringify({ isAuthenticated: true, hasAccessToken: true, hasRefreshToken: true })).ok, true);
  assert.equal(parseAuth('cursor', JSON.stringify({ isAuthenticated: true, hasApiKey: true })).ok, false);
  assert.equal(parseAuth('cursor', 'logged in').ok, false);
  const spec = buildCommand('cursor', 'auto');
  assert.equal(spec.file, 'cursor-agent');
  assert.ok(spec.args.includes('enabled'));
  assert.ok(!spec.args.some(a => ['--api-key', '--yolo', '--force'].includes(a)));
  assert.equal(spec.env.CURSOR_API_KEY, undefined);
});

test('Gemini requires cached Google OAuth and forces that method for execution', () => {
  const root = fixtureRoot();
  try {
    mkdirSync(join(root, '.gemini'));
    assert.equal(geminiAuth(root).ok, false);
    writeFileSync(join(root, '.gemini/settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
    assert.equal(geminiAuth(root).ok, false);
    writeFileSync(join(root, '.gemini/oauth_creds.json'), JSON.stringify({ refresh_token: 'fake-fixture-only' }));
    assert.equal(geminiAuth(root).ok, true);
    writeFileSync(join(root, '.gemini/settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
    assert.equal(geminiAuth(root).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const spec = buildCommand('gemini', 'gemini-2.5-pro');
  assert.ok(spec.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH.endsWith('gemini-settings.json'));
  assert.equal(spec.env.GEMINI_API_KEY, undefined);
  assert.ok(!spec.args.includes('--yolo'));
});

test('Gemini completion and quota events use the shared result policy', () => {
  assert.equal(classifyResult({ code: 0, output: '{"type":"init","session_id":"fixture"}\n{"type":"result","status":"success"}' }).kind, 'success');
  assert.equal(classifyResult({ code: 1, output: '{"type":"result","status":"error","error":{"message":"Quota exceeded"}}' }).kind, 'quota');
  assert.equal(classifyResult({ code: 0, output: '{"type":"result","status":"error","error":{"message":"Permission denied"}}' }).kind, 'permission');
});

test('all four providers can hand off the same worktree with no real provider calls', async () => {
  const root = fixtureRoot();
  const store = new Store(join(root, 'state'));
  try {
    const adapters = {};
    for (const id of PROVIDERS) {
      store.saveProvider({ id, enabled: true, billingConfirmed: true, model: 'fixture' });
      adapters[id] = fixtureAdapter(id === 'gemini' ? 'finish' : 'quota');
    }
    const task = createTask(store, { repo: initRepo(root), prompt: 'Four-provider fixture' });
    const result = await new Controller(store, { adapters }).run(task.id);
    assert.equal(result.status, 'needs_review');
    assert.deepEqual(result.attempts.map(a => a.provider), PROVIDERS);
    assert.deepEqual(result.attempts.map(a => a.outcome), ['quota', 'quota', 'quota', 'success']);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
