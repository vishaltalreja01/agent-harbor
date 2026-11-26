import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { readPolicy, assertExecution, atomicJson } from '../src/cezar-policy.mjs';
import { cachedGoogleStatus, probeGoogleLogin, googleStatusFile } from '../src/gemini-google.mjs';
import { authStatus } from '../src/providers.mjs';
import { subscriptionEnv } from '../src/process.mjs';
import { fileURLToPath } from 'node:url';

export function modelArgument(args) {
  const index = args.findIndex(a => a === '--model' || a === '-m');
  return index >= 0 ? args[index + 1] : args.find(a => a.startsWith('--model='))?.slice(8);
}
function without(args, flags, valued = []) {
  const result = [];
  for (let i = 0; i < args.length; i++) {
    if (valued.includes(args[i])) { i++; continue; }
    if (flags.includes(args[i]) || valued.some(f => args[i].startsWith(f + '='))) continue;
    result.push(args[i]);
  }
  return result;
}
export function bridgeArgs(provider, args, model) {
  if (args.some(a => /^(--api-key|--with-api-key|--cloud|--oss)(=|$)/.test(a))) throw new Error('Only local subscription authentication is allowed.');
  if (provider === 'codex') return ['-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', ...args];
  let next = without(args, ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--force', '-f', '--yolo'], ['--model', '-m', '--sandbox']);
  next = next.filter(a => !a.startsWith('--model='));
  next.push('--model', model);
  if (provider === 'cursor') return [...next, '--sandbox', 'enabled'];
  if (provider === 'gemini') return [...without(next, [], ['--approval-mode']), '--approval-mode', 'auto_edit', '--extensions', 'none'];
  let settings = {};
  const index = next.indexOf('--settings');
  if (index >= 0) {
    const raw = next[index + 1];
    settings = JSON.parse(raw.startsWith('{') ? raw : readFileSync(raw, 'utf8'));
  }
  next = without(next, [], ['--settings', '--setting-sources', '--tools', '--permission-prompts']);
  return [...next, '--safe-mode', '--restricted', '--setting-sources', '', '--permission-prompts', 'none',
    '--tools', 'Read,Write,Edit,Glob,Grep', '--settings', JSON.stringify({ ...settings, forceLoginMethod: 'claudeai', disableAllHooks: true })];
}
export function bridgeEnv(provider, source = process.env) {
  const env = subscriptionEnv(source);
  // Cezar's per-task collaboration authority. No API keys, cloud profiles, endpoints, or arbitrary NODE_OPTIONS.
  for (const key of ['CEZ_BIN', 'CEZ_API_URL', 'CEZ_TASK_ID', 'CEZ_PROJECT_ID', 'CEZ_HANDOFF_FILE',
    'CEZ_TODOS_FILE', 'CEZ_ARTIFACTS_DIR', 'CEZ_ATTEMPT', 'CEZ_SHARED_CACHE_DIR', 'CEZ_DISPATCH_TOKEN',
    'CEZ_DISPATCH_CAPABILITY', 'CEZ_GITHUB_CAPABILITY', 'CEZ_HOME', 'CEZ_BASE', 'CEZ_TREE_DIR',
    'CEZ_RUN_ID', 'CEZ_WORKTREE', 'CEZ_BRANCH', 'CEZ_STEP_ID']) if (source[key]) env[key] = source[key];
  if (provider === 'gemini') env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = fileURLToPath(new URL('../config/gemini-settings.json', import.meta.url));
  return env;
}
export function codexRequest(policy, request) {
  if (['thread/start', 'thread/resume', 'thread/fork', 'turn/start'].includes(request.method)) {
    const provider = assertExecution(policy, 'codex', request.params?.model);
    request.params = { ...request.params, model: provider.model };
    if (request.method.startsWith('thread/')) {
      request.params.modelProvider = 'openai';
      request.params.sandbox = request.params.sandbox === 'read-only' ? 'read-only' : 'workspace-write';
      request.params.approvalPolicy = 'never';
    }
    if (request.method === 'turn/start' && request.params.sandboxPolicy?.type !== 'readOnly') request.params.sandboxPolicy = {
      type: 'workspaceWrite', writableRoots: [process.cwd(), ...(process.env.CEZ_ARTIFACTS_DIR ? [process.env.CEZ_ARTIFACTS_DIR] : [])], networkAccess: false,
      excludeTmpdirEnvVar: true, excludeSlashTmp: true,
    };
  }
  return request;
}
async function main() {
  const provider = basename(process.argv[1]);
  const policy = readPolicy();
  const config = policy.providers[provider];
  if (!config?.binary) throw new Error(`${provider} CLI is not installed.`);
  const args = process.argv.slice(2);
  if (args.some(a => /^(--api-key|--with-api-key)(=|$)/.test(a))) throw new Error('API-key authentication is disabled.');
  // Cezar's Connect action opens the CLI with no arguments. Allow the Google-only
  // interactive login screen even while task dispatch is disabled.
  const interactiveGeminiLogin = provider === 'gemini' && args.length === 0;
  const metadata = interactiveGeminiLogin || args.some(a => ['--version', '-v', '--help', '-h', '--list-models'].includes(a)) ||
    ['auth', 'login', 'status', 'whoami', 'models', 'about'].includes(args[0]);
  const rpc = provider === 'codex' && args.includes('app-server');
  if (provider === 'gemini' && !interactiveGeminiLogin && !args.includes('--help') && !cachedGoogleStatus()) {
    const status = await probeGoogleLogin({ timeoutMs: metadata ? 5000 : 15000 });
    atomicJson(googleStatusFile, status);
  }
  let forwarded = args;
  if (interactiveGeminiLogin) forwarded = ['--approval-mode', 'plan'];
  if (!metadata && !rpc) {
    const checked = assertExecution(policy, provider, modelArgument(args));
    if (!authStatus(provider).ok) throw new Error(`${provider}: a valid subscription/browser login is required. Run the official CLI login flow first.`);
    forwarded = bridgeArgs(provider, args, checked.model);
  } else if (provider === 'codex') forwarded = bridgeArgs(provider, args, config.model);
  const child = spawn(config.binary, forwarded, { env: bridgeEnv(provider), stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.on('error', () => {});
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  if (rpc) {
    const input = createInterface({ input: process.stdin });
    input.on('line', line => {
      let request;
      try {
        request = JSON.parse(line);
        child.stdin.write(JSON.stringify(codexRequest(readPolicy(), request)) + '\n');
      } catch (error) {
        if (request?.id !== undefined) process.stdout.write(JSON.stringify({ id: request.id,
          error: { code: -32602, message: error.message } }) + '\n');
        else { console.error(error.message); child.kill('SIGTERM'); }
      }
    });
    input.on('close', () => child.stdin.end());
    child.on('exit', () => { input.close(); process.stdin.destroy(); });
  } else process.stdin.pipe(child.stdin);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => {
    process.stdin.unpipe(child.stdin);
    process.stdin.destroy();
    process.exitCode = signal ? 1 : code ?? 1;
  });
}
if (process.argv[1]?.includes('/.cezar/bin/')) main().catch(error => { console.error(`Subscription policy: ${error.message}`); process.exitCode = 1; });
