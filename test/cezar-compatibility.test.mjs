import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { patchProfileMarkers, applyCezarCompatibility, patchGoogleDetection } from '../src/cezar-compatibility.mjs';
import { cezarPackage } from '../src/cezar-policy.mjs';
import { validGoogleStatus } from '../src/gemini-google.mjs';

test('folder compatibility patch is narrow, idempotent, and fails on unknown layouts', () => {
  const source = 'const markers = { gemini: [], antigravity: [], codex: ["auth.json"] };';
  const patched = patchProfileMarkers(source);
  assert.ok(patched.includes("gemini: ['settings.json', 'oauth_creds.json'],"));
  assert.ok(patched.includes('codex: ["auth.json"]'));
  assert.equal(patchProfileMarkers(patched), patched);
  assert.throws(() => patchProfileMarkers('unknown layout'), /refused/);
});
test('native Cezar recognizes existing config folders without claiming Google authentication', async () => {
  applyCezarCompatibility();
  const root = mkdtempSync(join(tmpdir(), 'cezar-folders-'));
  try {
    const gemini = join(root, '.gemini'); mkdirSync(gemini);
    writeFileSync(join(gemini, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
    const { profileDirState } = await import('file://' + join(cezarPackage, 'dist/workspace/agent-profiles.js'));
    const { geminiHasCredentials } = await import('file://' + join(cezarPackage, 'dist/core/gemini-credentials.js'));
    assert.deepEqual(await profileDirState('gemini', gemini), { exists: true, looksValid: true });
    assert.deepEqual(await profileDirState('antigravity', gemini), { exists: true, looksValid: true });
    assert.equal(geminiHasCredentials({ GEMINI_CLI_HOME: root }), false);
    assert.deepEqual(await profileDirState('gemini', join(root, 'missing')), { exists: false, looksValid: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('Google verification expires and cannot be inferred from API-key settings or another account', () => {
  const status = { authenticated: true, forcedAuth: 'oauth-personal', modelRequests: 0, home: '/test', expiresAt: 200 };
  assert.equal(validGoogleStatus(status, '/test', 100), true);
  assert.equal(validGoogleStatus(status, '/other', 100), false);
  assert.equal(validGoogleStatus(status, '/test', 201), false);
  assert.equal(validGoogleStatus({ ...status, forcedAuth: 'gemini-api-key' }, '/test', 100), false);
  assert.equal(validGoogleStatus({ ...status, authenticated: false }, '/test', 100), false);
});
test('native Google compatibility patch is idempotent and does not globally permit personal OAuth', () => {
  const source = 'export function geminiHasCredentials(env = process.env) { return false; }';
  const patched = patchGoogleDetection(source);
  assert.ok(patched.includes('CEZ_GEMINI_GOOGLE_STATUS_FILE'));
  assert.ok(patched.includes('probe.expiresAt > Date.now()'));
  assert.ok(patched.endsWith('return false; }'));
  assert.equal(patchGoogleDetection(patched), patched);
});
test('native Cezar uses fresh Google evidence and never falls back to an API-key hint', async () => {
  applyCezarCompatibility();
  const root = mkdtempSync(join(tmpdir(), 'cezar-google-status-'));
  try {
    const file = join(root, 'status.json');
    const { geminiHasCredentials } = await import('file://' + join(cezarPackage, 'dist/core/gemini-credentials.js'));
    const status = { authenticated: true, forcedAuth: 'oauth-personal', modelRequests: 0, home: homedir(), expiresAt: Date.now() + 60000 };
    writeFileSync(file, JSON.stringify(status));
    const env = { CEZ_GEMINI_GOOGLE_STATUS_FILE: file, GEMINI_API_KEY: 'unused-fixture-key' };
    assert.equal(geminiHasCredentials(env), true);
    writeFileSync(file, JSON.stringify({ ...status, expiresAt: 1 }));
    assert.equal(geminiHasCredentials(env), false);
    writeFileSync(file, JSON.stringify({ ...status, forcedAuth: 'gemini-api-key' }));
    assert.equal(geminiHasCredentials(env), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
