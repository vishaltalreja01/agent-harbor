// Authentication/session handshake only. Never sends session/prompt or a model request.
import { probeGoogleLogin, googleStatusFile } from '../src/gemini-google.mjs';
import { atomicJson } from '../src/cezar-policy.mjs';
const result = await probeGoogleLogin();
atomicJson(googleStatusFile, result);
console.log(JSON.stringify({ authenticated: result.authenticated, forcedAuth: result.forcedAuth,
  modelRequests: result.modelRequests, model: result.model, availableModels: result.availableModels, reason: result.reason }, null, 2));
if (!result.authenticated) process.exitCode = 2;
