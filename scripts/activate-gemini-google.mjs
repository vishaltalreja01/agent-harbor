import { join } from 'node:path';
import { cachedGoogleStatus, probeGoogleLogin, googleStatusFile } from '../src/gemini-google.mjs';
import { atomicJson, initializePolicy, policyFile, configureCezar, cezarPackage } from '../src/cezar-policy.mjs';
const policy = initializePolicy();
let status = cachedGoogleStatus();
if (!status) {
  status = await probeGoogleLogin();
  atomicJson(googleStatusFile, status);
}
if (!status.authenticated) throw new Error(`Google-only login verification failed: ${status.reason}`);
const model = status.model || status.availableModels?.[0];
if (!model || !status.availableModels?.includes(model)) throw new Error('No verified Gemini model selection is available.');
Object.assign(policy.providers.gemini, {
  enabled: true, model, authMode: 'google-oauth-only', spendingMode: 'google-account-quota',
  // This is not a fabricated confirmation of the user's account billing settings.
  billingConfirmed: false, googleVerifiedAt: status.checkedAt,
});
delete policy.providers.gemini.blockedReason;
atomicJson(policyFile, policy);
await configureCezar({ policy });
const { listProjects } = await import('file://' + join(cezarPackage, 'dist/workspace/projects.js'));
const { getAgentFallbackPolicy, putAgentFallbackPolicy } = await import('file://' + join(cezarPackage, 'dist/workspace/agent-fallback.js'));
for (const project of await listProjects()) {
  const current = await getAgentFallbackPolicy(project.root);
  const candidate = { provider: 'gemini', profileId: 'default', model };
  const candidates = current.candidates.some(c => c.provider === 'gemini' && c.profileId === 'default')
    ? current.candidates.map(c => c.provider === 'gemini' && c.profileId === 'default' ? candidate : c)
    : [...current.candidates, candidate];
  const result = await putAgentFallbackPolicy(project.root, { enabled: current.enabled, candidates,
    expectedRevision: current.revision, expectedIncarnation: current.incarnation });
  if (result.conflict) throw new Error('Fallback settings changed concurrently. Run the activation command again to retry.');
}
console.log(JSON.stringify({ provider: 'gemini', authenticated: true, enabled: true, model,
  authentication: 'Google OAuth only', spendingMode: 'Google account quota', modelRequests: 0 }, null, 2));
