#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Store } from './store.mjs';
import { Controller, createTask } from './controller.mjs';
import { authStatus, validateProvider, buildCommand, PROVIDERS } from './providers.mjs';
import { lock } from './process.mjs';

const help = `agent-control — local subscription-only coding tasks (Node 24+, Ubuntu)

Commands:
  doctor                         Check installations, subscription login, and configuration
  configure --provider NAME --model ID
            --confirm-included-model --confirm-extra-usage-disabled
                                 Enable an included model after checking account billing
  disable --provider NAME        Disable dispatch to a provider
  create --repo PATH --prompt TEXT [--acceptance TEXT] [--providers claude,codex]
  list                           List tasks
  show TASK_ID                   Show task, attempts, checkpoints, and events
  run TASK_ID                    Execute once, handing off on quota/rate limits
  verify TASK_ID -- COMMAND ARGS  Run your explicit verification command in the task worktree
  recover --confirm-workers-stopped
                                 Recover after a dead controller; inspect orphan processes first

Global: --home PATH (default: agent-control/.agent-control)
No API keys, credit purchases, paid fallback, merges, or pushes are implemented.
Extra billing must also be disabled in each provider account. Models aren't enabled by default.
`;

async function main() {
  const raw = process.argv.slice(2);
  const separator = raw.indexOf('--');
  const trailing = separator < 0 ? [] : raw.slice(separator + 1);
  const { values, positionals } = parseArgs({ args: separator < 0 ? raw : raw.slice(0, separator),
    allowPositionals: true, strict: true, options: {
      home: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
      repo: { type: 'string' }, prompt: { type: 'string' }, acceptance: { type: 'string' },
      providers: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      'confirm-included-model': { type: 'boolean' },
      'confirm-extra-usage-disabled': { type: 'boolean' },
      'confirm-workers-stopped': { type: 'boolean' },
    } });
  const [cmd, id] = positionals;
  if (!cmd || values.help) { console.log(help); return; }
  if (!['doctor', 'configure', 'disable', 'create', 'list', 'show', 'run', 'verify', 'recover'].includes(cmd))
    throw new Error(`Unknown command: ${cmd}`);
  const root = resolve(values.home ?? fileURLToPath(new URL('../.agent-control', import.meta.url)));
  const store = new Store(root);
  const controller = new Controller(store);
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    let output;
    switch (cmd) {
      case 'doctor': {
        const providers = PROVIDERS.map(name => ({ provider: name, auth: authStatus(name),
          ...store.provider(name) }));
        output = { home: root, node: process.version, platform: process.platform,
          billing: 'subscription-only; account overages must be disabled separately', providers,
          recoveryRequired: store.list().filter(t => ['running', 'verifying'].includes(t.status)).map(t => t.id) };
        break;
      }
      case 'configure': {
        const name = validateProvider(values.provider);
        buildCommand(name, values.model); // Validate before persisting.
        if (!values['confirm-included-model'] || !values['confirm-extra-usage-disabled'])
          throw new Error('Check that the model is included and account extra usage/overages are disabled, then supply both confirmation flags.');
        const release = lock(root);
        try {
          const provider = { ...store.provider(name), model: values.model, enabled: true,
            billingConfirmed: true, confirmedAt: new Date().toISOString() };
          store.saveProvider(provider);
          output = provider;
        } finally { release(); }
        break;
      }
      case 'disable': {
        const name = validateProvider(values.provider);
        const release = lock(root);
        try { const provider = { ...store.provider(name), enabled: false }; store.saveProvider(provider); output = provider; }
        finally { release(); }
        break;
      }
      case 'create': {
        if (!values.repo) throw new Error('--repo is required.');
        output = createTask(store, { repo: values.repo, prompt: values.prompt, acceptance: values.acceptance,
          providers: values.providers?.split(',').map(p => p.trim()) });
        break;
      }
      case 'list': output = store.list().map(({ id, status, prompt, workspace }) => ({ id, status, prompt, workspace })); break;
      case 'show': output = { ...store.get(id), events: store.events(id) }; break;
      case 'run': output = await controller.run(id, { signal: abort.signal }); break;
      case 'verify': output = await controller.verify(id, trailing, { signal: abort.signal }); break;
      case 'recover': output = { recovered: controller.recover(values['confirm-workers-stopped']) }; break;
    }
    console.log(JSON.stringify(output, null, 2));
    if (output?.status === 'blocked') process.exitCode = 2;
    if (abort.signal.aborted) process.exitCode = 130;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    store.close();
  }
}

main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
