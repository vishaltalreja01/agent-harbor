import { parseArgs } from 'node:util';
import { initializePolicy, atomicJson, policyFile, configureCezar, syncFallbacks, discoverProviderBinary } from '../src/cezar-policy.mjs';
import { validateProvider, buildCommand, authStatus } from '../src/providers.mjs';
const { values } = parseArgs({ options: {
  provider: { type: 'string' }, model: { type: 'string' }, disable: { type: 'boolean' },
  'confirm-included-model': { type: 'boolean' }, 'confirm-extra-usage-disabled': { type: 'boolean' },
} });
const id = validateProvider(values.provider);
const policy = initializePolicy();
if (values.disable) policy.providers[id].enabled = false;
else {
  buildCommand(id, values.model);
  if (!values['confirm-included-model'] || !values['confirm-extra-usage-disabled']) throw new Error('Confirm the included model and disabled account extra usage with both confirmation flags.');
  const binary = discoverProviderBinary(id);
  if (!binary) throw new Error(`${id} CLI was not found on PATH. Install it, sign in, then run configure again.`);
  Object.assign(policy.providers[id], { binary, model: values.model, enabled: true, billingConfirmed: true, confirmedAt: new Date().toISOString() });
}
atomicJson(policyFile, policy);
await configureCezar({ policy });
await syncFallbacks(policy, { force: true });
console.log(JSON.stringify({ provider: id, ...policy.providers[id], auth: authStatus(id) }, null, 2));
console.log('Provider policy saved. The bridge reads it on every launch; restart Cezar to refresh default model selections.');
