import { existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, accessSync, constants, renameSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from './providers.mjs';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
export const cezarRoot = join(projectRoot, '.cezar');
export const policyFile = join(cezarRoot, 'subscription-policy.json');
export const cezarPackage = join(projectRoot, '.tools/cezar/node_modules/@open-mercato/cezar');
export const instructions = `Use only the configured subscription model. Work locally in the task worktree.
Never push a branch, open or modify a pull request, merge, publish a repository, deploy, buy credits,
enable extra usage, change billing/authentication, or invoke a different model provider yourself.
Prepare changes, verification evidence, and a local PR description for the owner instead.
Use Cezar's task notes and handoff tools to communicate progress and remaining work.
When usage is exhausted, report it and let Cezar's fallback policy select the next account.
Do not repeat external actions with an uncertain outcome. Never invent test results.`;

export function atomicJson(path, data) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, path);
}
export function readPolicy(path = policyFile) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (value.version !== 1 || !value.providers || value.publish !== false) throw new Error('Invalid subscription policy; execution refused.');
  return value;
}
function findBinary(name) {
  for (const dir of (process.env.PATH || '').split(':')) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      const real = realpathSync(path);
      if (!real.startsWith(join(cezarRoot, 'bin') + '/')) return real;
    } catch { /* next PATH entry */ }
  }
  return null;
}
export function discoverProviderBinary(id) {
  return id === 'gemini' ? join(projectRoot, '.tools/gemini/node_modules/.bin/gemini')
    : findBinary(id === 'cursor' ? 'cursor-agent' : id);
}
export function initializePolicy() {
  if (existsSync(policyFile)) return readPolicy();
  const legacy = join(projectRoot, '.agent-control/control.sqlite');
  let imported = [];
  let tasks = [];
  if (existsSync(legacy)) {
    const db = new DatabaseSync(legacy, { readOnly: true });
    try {
      imported = db.prepare('SELECT body FROM providers').all().map(r => JSON.parse(r.body));
      tasks = db.prepare('SELECT body FROM tasks').all().map(r => JSON.parse(r.body));
    } finally { db.close(); }
  }
  const providers = Object.fromEntries(PROVIDERS.map(id => {
    const old = imported.find(p => p.id === id) || {};
    const binary = discoverProviderBinary(id);
    return [id, { enabled: old.enabled === true && old.billingConfirmed === true && Boolean(old.model),
      model: old.model || null, billingConfirmed: old.billingConfirmed === true,
      confirmedAt: old.confirmedAt || null, binary }];
  }));
  const policy = { version: 1, publish: false, importedAt: new Date().toISOString(), providers };
  atomicJson(join(cezarRoot, 'migration-backup.json'), { imported, tasks });
  atomicJson(policyFile, policy);
  return policy;
}
export function assertExecution(policy, provider, requestedModel) {
  const p = policy.providers[provider];
  const googleQuotaOnly = provider === 'gemini' && p?.authMode === 'google-oauth-only' && p?.spendingMode === 'google-account-quota';
  if (!p?.enabled || !(p.billingConfirmed || googleQuotaOnly) || !p.model) throw new Error(`${provider}: subscription dispatch is disabled. Configure an included model with npm run configure first.`);
  if (requestedModel && requestedModel !== p.model) throw new Error(`${provider}: model ${requestedModel} is not the approved subscription model (${p.model}). Update the provider policy before using it.`);
  return p;
}
export function providerEnvironment(policy) {
  const wrappers = {};
  const entry = join(projectRoot, 'scripts/provider-bridge.mjs');
  mkdirSync(join(cezarRoot, 'bin'), { recursive: true, mode: 0o700 });
  for (const id of PROVIDERS) {
    const path = join(cezarRoot, 'bin', id);
    // Fixed, generated paths; shell is not involved in provider execution.
    writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify('file://' + entry)};\n`, { mode: 0o700 });
    wrappers[id === 'cursor' ? 'CEZ_CURSOR_AGENT_BIN' : `CEZ_${id.toUpperCase()}_BIN`] = path;
  }
  return wrappers;
}
export async function configureCezar({ root = cezarRoot, policy = initializePolicy() } = {}) {
  process.env.CEZ_HOME = root;
  const configPath = join(root, 'config.json');
  let existing = {};
  try { existing = JSON.parse(readFileSync(configPath, 'utf8')); } catch { /* new workspace */ }
  const models = Object.fromEntries(PROVIDERS.filter(id => policy.providers[id]?.model).map(id => [id, policy.providers[id].model]));
  const config = { ...existing, branding: { name: 'Cezar' }, browseRoot: resolve(projectRoot, '..'),
    projectsDir: resolve(projectRoot, '..'), skillsAutoUpdate: false, updateChannel: 'development',
    systemPrompt: instructions, composerDefaults: { autonomous: true, worktree: true },
    resources: { ...existing.resources, maxParallel: 2, worktreeRetentionDefault: 0 },
    agentDefaults: { runner: 'claude', models },
    disabledProviders: ['opencode', 'pi', 'omp', 'junie', 'antigravity', 'copilot', 'kimi'],
    telemetry: { consent: 'denied', policyVersion: 1, decidedAt: new Date().toISOString() } };
  atomicJson(configPath, config);
  const { registerProject, listProjects } = await import('file://' + join(cezarPackage, 'dist/workspace/projects.js'));
  await registerProject(projectRoot);
  await syncFallbacks(policy, { root });
  // Only our control project is scaffolded. Other repositories keep their own configuration.
  const ownConfig = join(projectRoot, '.ai/cezar/config.json');
  let own = {};
  try { own = JSON.parse(readFileSync(ownConfig, 'utf8')); } catch { /* first launch */ }
  atomicJson(ownConfig, { ...own, skillsRepos: [], defaultRunner: 'claude', defaultModels: models,
    plannerModel: models.claude || 'sonnet', liveTitleUpdates: false, reviewGate: true,
    taskWorkspace: 'worktree', landing: 'review', worktreeRetention: 0, systemPrompt: instructions });
  return config;
}
export async function syncFallbacks(policy, { root = cezarRoot, force = false } = {}) {
  process.env.CEZ_HOME = root;
  const { listProjects } = await import('file://' + join(cezarPackage, 'dist/workspace/projects.js'));
  const { getAgentFallbackPolicy, putAgentFallbackPolicy } = await import('file://' + join(cezarPackage, 'dist/workspace/agent-fallback.js'));
  for (const project of await listProjects()) {
    const projectDir = project.root ?? project.path;
    if (!projectDir) continue;
    installWorkflow(projectDir, policy);
    const current = await getAgentFallbackPolicy(projectDir);
    if (!force && current.revision > 0) continue;
    const candidates = PROVIDERS.filter(id => policy.providers[id]?.enabled).map(provider => ({
      provider, profileId: 'default', model: policy.providers[provider].model,
    }));
    if (JSON.stringify(current.candidates) !== JSON.stringify(candidates) || current.enabled !== Boolean(candidates.length)) {
      const result = await putAgentFallbackPolicy(projectDir, { candidates, enabled: Boolean(candidates.length),
        expectedRevision: current.revision, expectedIncarnation: current.incarnation });
      if (result.conflict) throw new Error('Fallback policy changed concurrently. Restart to reload it.');
    }
  }
}
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
export function installWorkflow(root, policy) {
  if (!existsSync(root)) return;
  const path = join(root, '.ai/cezar/workflows/subscription-development.yaml');
  if (existsSync(path)) return;
  const planner = policy.providers.claude?.model;
  const coder = policy.providers.codex?.model;
  if (!planner || !coder) return;
  const command = script => `${shellQuote(process.execPath)} ${shellQuote(join(projectRoot, 'scripts', script))}`;
  atomicJson(path, {
    name: 'subscription-development',
    description: 'Plan, implement, test, independently review, and prepare local PR artifacts. Never publish.',
    steps: [
      { id: 'plan', runner: 'claude', model: planner, prompt: '{{task}}\nInspect the repository, write a concise implementation plan in the task handoff notes, and identify acceptance criteria. Do not push or open a PR.' },
      { id: 'implement', runner: 'codex', model: coder, prompt: '{{task}}\nRead the existing plan and task notes, implement the change, and add useful regression tests. Preserve useful previous work. Do not push or open a PR.' },
      { id: 'verify', command: command('verify-project.mjs'), onFail: { retry: 'implement', max: 2 } },
      { id: 'review', runner: 'claude', model: planner, prompt: 'Independently review the task diff, acceptance criteria, tests, and security implications. Record concrete findings in task handoff notes. Do not publish, push, or open a PR. Do not claim verification without evidence.' },
      { id: 'verify-final', command: command('verify-project.mjs'), onFail: { retry: 'implement', max: 1 } },
      { id: 'prepare-local-review', command: command('prepare-review.mjs') },
    ],
  });
}
