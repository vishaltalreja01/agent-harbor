import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../src/cezar-policy.mjs';
import { subscriptionEnv } from '../src/process.mjs';

function freshCopy(t) {
  const temp = mkdtempSync(join(tmpdir(), 'agent-control-setup-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'source');
  const home = join(temp, 'home');
  mkdirSync(root); mkdirSync(home);
  for (const entry of ['src', 'scripts', 'config', 'package.json']) cpSync(join(projectRoot, entry), join(root, entry), { recursive: true });
  // Reuse installed dependencies only. Never copy the owner's state or account files.
  mkdirSync(join(root, '.tools'));
  for (const tool of ['cezar', 'gemini']) symlinkSync(join(projectRoot, '.tools', tool), join(root, '.tools', tool));
  const env = { ...subscriptionEnv(), HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache') };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  function run(script, args = []) {
    const result = spawnSync(process.execPath, [join(root, 'scripts', script), ...args], {
      cwd: root, env, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    return result;
  }
  const policyPath = join(root, '.cezar/subscription-policy.json');
  return { root, home, env, run, policyPath, policy: () => JSON.parse(readFileSync(policyPath, 'utf8')) };
}

test('fresh setup needs no owner state, disables all providers, and preserves later approvals', t => {
  const copy = freshCopy(t);
  assert.equal(existsSync(copy.policyPath), false);
  copy.run('setup.mjs');
  const policy = copy.policy();
  assert.equal(policy.publish, false);
  for (const provider of Object.values(policy.providers)) {
    assert.equal(provider.enabled, false);
    assert.equal(provider.model, null);
    assert.equal(provider.billingConfirmed, false);
  }
  const config = JSON.parse(readFileSync(join(copy.root, '.cezar/config.json'), 'utf8'));
  assert.ok(JSON.stringify(config).includes(copy.root));
  assert.ok(!JSON.stringify(config).includes(projectRoot));
  assert.equal(existsSync(join(copy.home, '.config/systemd/user/cezar-local.service')), false);
  policy.providers.codex = { ...policy.providers.codex, model: 'fixture-model', enabled: true, billingConfirmed: true };
  writeFileSync(copy.policyPath, JSON.stringify(policy));
  copy.run('setup.mjs');
  assert.deepEqual(copy.policy(), policy);
});

test('Gemini activation initializes missing policy using cached verification without a model call', t => {
  const copy = freshCopy(t);
  mkdirSync(join(copy.root, '.cezar'));
  writeFileSync(join(copy.root, '.cezar/gemini-google-status.json'), JSON.stringify({
    authenticated: true, forcedAuth: 'oauth-personal', modelRequests: 0, home: copy.home,
    checkedAt: new Date().toISOString(), expiresAt: Date.now() + 60000,
    model: 'fixture-model', availableModels: ['fixture-model'],
  }));
  copy.run('activate-gemini-google.mjs');
  const policy = copy.policy();
  assert.equal(policy.providers.gemini.enabled, true);
  assert.equal(policy.providers.gemini.model, 'fixture-model');
  assert.equal(policy.providers.gemini.billingConfirmed, false);
  for (const id of ['claude', 'codex', 'cursor']) assert.equal(policy.providers[id].enabled, false);
});

test('configure discovers a CLI installed after setup without enabling other providers', t => {
  const copy = freshCopy(t);
  copy.run('setup.mjs');
  const initial = copy.policy();
  initial.providers.codex.binary = null;
  writeFileSync(copy.policyPath, JSON.stringify(initial));
  const bin = join(copy.home, 'bin'); mkdirSync(bin);
  const executable = join(bin, 'codex');
  writeFileSync(executable, `#!${process.execPath}\nconsole.log('Logged in using ChatGPT');\n`, { mode: 0o700 });
  copy.env.PATH = `${bin}:${copy.env.PATH}`;
  copy.run('configure-provider.mjs', ['--provider', 'codex', '--model', 'fixture-model',
    '--confirm-included-model', '--confirm-extra-usage-disabled']);
  const policy = copy.policy();
  assert.equal(policy.providers.codex.binary, executable);
  assert.equal(policy.providers.codex.enabled, true);
  for (const id of ['claude', 'gemini', 'cursor']) assert.equal(policy.providers[id].enabled, false);
});
