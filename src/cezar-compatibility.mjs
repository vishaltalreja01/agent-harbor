import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cezarPackage } from './cezar-policy.mjs';

// Cezar 0.20.0 checks the default account folder even for providers that cannot
// have extra profiles. Their empty marker arrays therefore always report invalid.
// Recognizing configuration files fixes folder diagnostics, not authentication.
export function patchProfileMarkers(source) {
  let next = source;
  for (const provider of ['gemini', 'antigravity']) {
    const before = `${provider}: [],`;
    const after = `${provider}: ['settings.json', 'oauth_creds.json'],`;
    if (next.includes(before)) next = next.replace(before, after);
    else if (!next.includes(after)) throw new Error(`Unknown ${provider} profile marker layout; compatibility patch refused.`);
  }
  return next;
}
export function applyCezarCompatibility() {
  const version = JSON.parse(readFileSync(join(cezarPackage, 'package.json'), 'utf8')).version;
  if (version !== '0.20.0') throw new Error(`Cezar ${version} needs compatibility review before applying the 0.20.0 folder-check patch.`);
  const path = join(cezarPackage, 'dist/core/agent-profiles.js');
  const original = readFileSync(path, 'utf8');
  const corrected = patchProfileMarkers(original);
  if (corrected !== original) writeFileSync(path, corrected);
  const authPath = join(cezarPackage, 'dist/core/gemini-credentials.js');
  const originalAuth = readFileSync(authPath, 'utf8');
  const correctedAuth = patchGoogleDetection(originalAuth);
  if (originalAuth !== correctedAuth) writeFileSync(authPath, correctedAuth);
  return { version, changed: corrected !== original };
}
export function patchGoogleDetection(source) {
  if (source.includes('CEZ_GEMINI_GOOGLE_STATUS_FILE')) return source;
  const signature = 'export function geminiHasCredentials(env = process.env) {';
  if (!source.includes(signature)) throw new Error('Unknown Gemini auth detector layout; compatibility patch refused.');
  return source.replace(signature, signature + `
    // This installation uses a short-lived, real Google-only ACP auth handshake.
    // Never infer API-key authorization from an old saved auth selection.
    if (env.CEZ_GEMINI_GOOGLE_STATUS_FILE) {
        try {
            const probe = JSON.parse(readFileSync(env.CEZ_GEMINI_GOOGLE_STATUS_FILE, 'utf8'));
            return probe.authenticated === true && probe.forcedAuth === 'oauth-personal' &&
                probe.modelRequests === 0 && probe.home === homedir() && probe.expiresAt > Date.now();
        } catch { return false; }
    }
`);
}
