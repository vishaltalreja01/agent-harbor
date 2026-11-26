import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { subscriptionEnv } from './process.mjs';
import { cachedGoogleStatus } from './gemini-google.mjs';

export const PROVIDERS = ['claude', 'codex', 'cursor', 'gemini'];
const localGemini = fileURLToPath(new URL('../.tools/gemini/node_modules/.bin/gemini', import.meta.url));
export function executable(name) {
  return name === 'cursor' ? 'cursor-agent' : name === 'gemini' && existsSync(localGemini) ? localGemini : name;
}

export function geminiAuth(home = process.env.HOME) {
  if (cachedGoogleStatus(home)) return { ok: true, method: 'verified_google_oauth' };
  // Inspect only the local auth method/cache. No token is printed or sent anywhere.
  try {
    const settings = JSON.parse(readFileSync(join(home, '.gemini/settings.json'), 'utf8'));
    if (settings.security?.auth?.selectedType !== 'oauth-personal') return { ok: false, reason: 'google_login_required' };
    const cached = JSON.parse(readFileSync(join(home, '.gemini/oauth_creds.json'), 'utf8'));
    if (typeof cached.refresh_token !== 'string' || !cached.refresh_token) return { ok: false, reason: 'google_login_required' };
    return { ok: true, method: 'cached_google_login', cached: true };
  } catch { return { ok: false, reason: 'google_login_required' }; }
}

export function validateProvider(name) {
  if (!PROVIDERS.includes(name)) throw new Error(`Unsupported provider: ${name}. Supported: ${PROVIDERS.join(', ')}`);
  return name;
}

export function authStatus(name) {
  validateProvider(name);
  if (name === 'gemini') {
    const installed = spawnSync(executable(name), ['--version'], { env: subscriptionEnv(), encoding: 'utf8', timeout: 10000 });
    if (installed.error || installed.status !== 0) return { ok: false, reason: 'not_installed_or_unavailable' };
    return geminiAuth();
  }
  const args = name === 'codex' ? ['login', 'status'] : name === 'cursor' ? ['status', '--format', 'json'] : ['auth', 'status', '--json'];
  const result = spawnSync(executable(name), args, { env: subscriptionEnv(), encoding: 'utf8',
    timeout: 10000, maxBuffer: 1024 * 1024 });
  if (result.error?.code === 'ENOENT') return { ok: false, reason: 'not_installed' };
  if (result.error || result.status !== 0) return { ok: false, reason: 'login_required_or_unavailable' };
  return parseAuth(name, `${result.stdout}\n${result.stderr}`);
}

export function parseAuth(name, output) {
  if (name === 'cursor') {
    try {
      const info = JSON.parse(output.trim());
      return info.isAuthenticated === true && info.hasAccessToken === true && info.hasRefreshToken === true
        ? { ok: true, method: 'browser_login' } : { ok: false, reason: 'browser_login_required' };
    } catch { return { ok: false, reason: 'unrecognized_auth_status' }; }
  }
  if (name === 'codex') {
    return /logged in using chatgpt/i.test(output) && !/using an api key/i.test(output)
      ? { ok: true, method: 'subscription' } : { ok: false, reason: 'subscription_login_not_confirmed' };
  }
  try {
    const info = JSON.parse(output.trim());
    return info.loggedIn === true && info.authMethod === 'claude.ai' &&
      info.apiProvider === 'firstParty' && Boolean(info.subscriptionType)
      ? { ok: true, method: 'subscription' } : { ok: false, reason: 'subscription_login_not_confirmed' };
  } catch { return { ok: false, reason: 'unrecognized_auth_status' }; }
}

export function buildCommand(name, model) {
  validateProvider(name);
  if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model))
    throw new Error('Choose an explicit included model ID (letters, digits, periods, underscores, colons, hyphens).');
  const env = subscriptionEnv();
  if (name === 'cursor') return { file: executable(name), env,
    args: ['--print', '--output-format', 'stream-json', '--model', model, '--sandbox', 'enabled'] };
  if (name === 'gemini') return { file: executable(name),
    env: { ...env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: fileURLToPath(new URL('../config/gemini-settings.json', import.meta.url)) },
    args: ['--prompt', 'Complete the task provided on stdin.', '--output-format', 'stream-json', '--model', model,
      '--approval-mode', 'auto_edit', '--extensions', 'none', '--allowed-mcp-server-names', '__relay_no_mcp__'] };
  if (name === 'codex') return {
    file: 'codex', env,
    args: ['-a', 'never', 'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral',
      '--json', '--color', 'never', '--sandbox', 'workspace-write', '--model', model,
      '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"',
      '-c', 'sandbox_workspace_write.network_access=false', '-c', 'web_search="disabled"', '-'],
  };
  return {
    file: 'claude', env,
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--model', model,
      '--safe-mode', '--restricted', '--setting-sources', '', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}', '--settings',
      '{"forceLoginMethod":"claudeai","disableAllHooks":true}',
      '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
      '--tools', 'Read,Write,Edit,Glob,Grep'],
  };
}

function failureKind(text) {
  if (/insufficient_quota|usage_limit_reached|quota[_ ]exceeded|credit balance|usage limit|out of credits|you.ve hit your limit|hit your usage limit/i.test(text)) return 'quota';
  if (/rate_limit|rate limit|too many requests|\b429\b/i.test(text)) return 'rate_limit';
  if (/unauthorized|authentication|invalid.*token|login required|not logged in|\b401\b/i.test(text)) return 'auth';
  if (/permission[_ ]denied|permission denials|requires approval|approval required/i.test(text)) return 'permission';
  if (/ECONNRESET|ENOTFOUND|ETIMEDOUT|connection.*failed|network.*error/i.test(text)) return 'network';
  return 'failed';
}

export function classifyResult(result) {
  if (result.timedOut) return { kind: 'timeout' };
  if (result.interrupted) return { kind: 'interrupted' };
  if (result.error) return { kind: 'failed' };
  let success = false;
  let session;
  const errors = [];
  let permissionDenied = false;
  for (const line of result.output.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'thread.started') session = event.thread_id;
    if (event.type === 'system' && event.subtype === 'init') session = event.session_id;
    if (event.type === 'init') session = event.session_id;
    if (event.type === 'turn.completed') success = true;
    if (event.type === 'result') {
      if ((event.subtype === 'success' || event.status === 'success') && !event.is_error) success = true;
      else errors.push(JSON.stringify(event));
      if (event.permission_denials?.length) permissionDenied = true;
    }
    if (['error', 'turn.failed'].includes(event.type) || event.is_error === true)
      errors.push(JSON.stringify(event));
  }
  if (permissionDenied) return { kind: 'permission', session };
  // Inspect only actual failure events; assistant text mentioning limits is not a quota error.
  if (errors.length) return { kind: failureKind(errors.join('\n')), session };
  if (result.code === 0 && success) return { kind: 'success', session };
  // Some CLI failures use plain stderr instead of JSON.
  return { kind: result.code !== 0 ? failureKind(result.output) : 'protocol_error', session };
}

export const liveAdapters = Object.fromEntries(PROVIDERS.map(name => [name, {
  preflight: () => authStatus(name), command: model => buildCommand(name, model), classify: classifyResult,
}]));
