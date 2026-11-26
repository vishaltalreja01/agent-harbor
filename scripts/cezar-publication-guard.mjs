// Preloaded into Cezar itself. Do not mutate the installed vendor package.
import http from 'node:http';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { promisify } from 'node:util';

export function blockedRoute(method, path) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return false;
  return /\/(pr|push|publish|merge)(\/|$)/i.test(path) || /\/github\/.*\/(comments|reviews)(\/|$)/i.test(path);
}
export function blockedCommand(file, args = []) {
  const name = basename(String(file));
  if (name === 'git' && args.some(a => a === 'push')) return true;
  if (name === 'gh') {
    if (args.some(a => ['create', 'edit', 'merge', 'close', 'reopen', 'comment', 'review', 'delete', 'upload', 'publish', 'fork'].includes(a))) return true;
    if (args.includes('api') && args.some(a => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(a))) return true;
    if (args.includes('api') && args.some(a => /^(query=)?\s*mutation\b/.test(a))) return true;
  }
  return false;
}
const message = 'Publishing is disabled: the owner must explicitly request branch pushes or pull-request actions.';
const createServer = http.createServer;
http.createServer = function (...args) {
  const i = args.findIndex(arg => typeof arg === 'function');
  if (i >= 0) {
    const handler = args[i];
    args[i] = (req, res) => {
      const path = String(req.url || '').split('?')[0];
      if (blockedRoute(req.method, path)) {
        res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: message })); return;
      }
      handler(req, res);
    };
  }
  return createServer.apply(this, args);
};
for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const original = childProcess[key];
  childProcess[key] = function (file, args, ...rest) {
    if (blockedCommand(file, Array.isArray(args) ? args : [])) throw Object.assign(new Error(message), { code: 'EPERM' });
    return original.call(this, file, args, ...rest);
  };
  // execFile's native promisifier resolves {stdout, stderr}. Losing this symbol makes
  // every Cezar discovery probe treat a successful command as a missing installation.
  if (key === 'execFile') Object.defineProperty(childProcess[key], promisify.custom, {
    value: (...args) => new Promise((resolve, reject) => {
      childProcess[key](...args, (error, stdout, stderr) => {
        if (error) { error.stdout = stdout; error.stderr = stderr; reject(error); }
        else resolve({ stdout, stderr });
      });
    }),
  });
}
syncBuiltinESMExports();
