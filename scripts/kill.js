// Terminate the running society from any terminal: tries the control endpoint, then the PID file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const mode = process.argv[2] === 'stop' ? 'stop' : 'kill';
const pidFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'pid');
try {
  const r = await fetch(`http://127.0.0.1:${config.port}/api/ctl`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: mode }),
    signal: AbortSignal.timeout(2000),
  });
  console.log(`harness answered (${r.status}); ${mode} sent.`);
} catch {
  try {
    process.kill(+fs.readFileSync(pidFile, 'utf8'), 'SIGKILL');
    console.log('harness did not answer; killed by PID.');
  } catch { console.log('nothing running.'); }
}
