import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { Controller, createTask } from '../src/controller.mjs';
import { fixtureRoot, fixtureAdapter, initRepo } from '../test/helpers.mjs';

const root = fixtureRoot();
const store = new Store(join(root, 'state'));
try {
  for (const id of ['claude', 'codex']) store.saveProvider({ id, enabled: true, billingConfirmed: true, model: 'fixture' });
  const task = createTask(store, { repo: initRepo(root), prompt: 'Demonstrate a quota handoff without model calls.' });
  const controller = new Controller(store, { adapters: { claude: fixtureAdapter('quota'), codex: fixtureAdapter('finish') } });
  const result = await controller.run(task.id);
  await controller.verify(task.id, [process.execPath, '-e',
    'const fs=require("node:fs"); if(!fs.readFileSync("result.txt","utf8").includes("second agent")) process.exit(1)']);
  console.log(JSON.stringify({ simulated: true, liveProviderCalls: 0, root, task: task.id,
    workspace: result.workspace, status: result.status, attempts: result.attempts.map(a => ({ provider: a.provider, outcome: a.outcome })),
    verification: store.get(task.id).verification.outcome }, null, 2));
} finally { store.close(); }
