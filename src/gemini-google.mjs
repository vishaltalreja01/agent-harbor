import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { subscriptionEnv } from './process.mjs';

export const googleStatusFile = fileURLToPath(new URL('../.cezar/gemini-google-status.json', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
export function validGoogleStatus(status, home = process.env.HOME, now = Date.now()) {
  return status?.authenticated === true && status.forcedAuth === 'oauth-personal' &&
    status.modelRequests === 0 && status.home === home && status.expiresAt > now;
}
export function cachedGoogleStatus(home = process.env.HOME) {
  try { const value = JSON.parse(readFileSync(googleStatusFile, 'utf8')); return validGoogleStatus(value, home) ? value : null; }
  catch { return null; }
}
export async function probeGoogleLogin({ timeoutMs = 15000 } = {}) {
  const { AcpClient } = await import('file://' + join(root, '.tools/cezar/node_modules/@open-mercato/cezar/dist/core/acp-client.js'));
  const child = spawn(join(root, '.tools/gemini/node_modules/.bin/gemini'), ['--acp', '--approval-mode', 'plan', '--extensions', 'none'], {
    cwd: root, env: { ...subscriptionEnv(), NO_BROWSER: 'true', GEMINI_CLI_TRUST_WORKSPACE: 'true',
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(root, 'config/gemini-settings.json') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); });
  child.stdin.on('error', () => {}); child.on('error', () => {});
  const client = new AcpClient(child.stdin, child.stdout);
  const reading = client.run();
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs + 500);
  const status = { authenticated: false, forcedAuth: 'oauth-personal', modelRequests: 0,
    home: process.env.HOME, checkedAt: new Date().toISOString(), expiresAt: Date.now() + 5 * 60 * 1000 };
  try {
    status.stage = 'initialize';
    const init = await client.initialize(timeoutMs);
    status.googleLoginAdvertised = Boolean(init.authMethods?.some(method => method.id === 'oauth-personal'));
    // Gemini 0.71.1 refreshes/authenticates the selected Google client in session/new.
    // There is deliberately no session/prompt call anywhere in this probe.
    status.stage = 'google-session';
    const session = await client.newSession(root, timeoutMs);
    status.authenticated = true;
    status.stage = 'verified';
    status.model = session.models?.currentModelId || null;
    status.availableModels = session.models?.availableModels?.map(model => model.modelId) || [];
  } catch (error) {
    status.errorCode = error.code ?? null;
    status.diagnostic = String(error.message).replace(/https?:\/\/\S+/g, '[URL]')
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]+/g, '[account]')
      .replace(/[A-Za-z0-9_-]{30,}/g, '[redacted]').slice(0, 500);
    const detail = error.message + '\n' + stderr;
    status.reason = /UNSUPPORTED_CLIENT/.test(detail) ? 'unsupported_client'
      : /auth|credential|token|login|sign.?in/i.test(detail) ? 'google_authentication_required'
      : /timed out/i.test(detail) ? 'handshake_timeout' : 'handshake_failed';
    status.expiresAt = Date.now();
  } finally {
    clearTimeout(timer); client.close('Google login check finished'); child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 1000);
    await reading; clearTimeout(kill);
  }
  return status;
}
