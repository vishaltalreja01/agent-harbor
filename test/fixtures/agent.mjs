// This is a deterministic subprocess fixture. It never calls any provider.
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const mode = process.argv[2];
if (mode === 'quota') {
  writeFileSync('progress.txt', 'first agent completed this part\n');
  console.log(JSON.stringify({ type: 'error', error: { code: 'usage_limit_reached', message: 'Usage limit reached' } }));
  process.exitCode = 1;
} else if (mode === 'finish') {
  if (!existsSync('progress.txt') || !input.includes('after:claude:quota') && !input.includes('quota')) {
    console.error('Missing handoff state'); process.exitCode = 2;
  } else {
    writeFileSync('result.txt', readFileSync('progress.txt', 'utf8') + 'second agent completed the rest\n');
    console.log(JSON.stringify({ type: 'turn.completed', usage: {} }));
  }
} else if (mode === 'network') {
  console.error('ECONNRESET connection failed'); process.exitCode = 1;
} else if (mode === 'hang') {
  writeFileSync('started.txt', String(process.pid));
  setInterval(() => {}, 1000);
} else if (mode === 'descendant') {
  spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }).unref();
  console.log(JSON.stringify({ type: 'turn.completed' }));
} else if (mode === 'success') {
  console.log(JSON.stringify({ type: 'turn.completed' }));
} else {
  console.log('not a provider success event');
}
