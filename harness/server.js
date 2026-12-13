// The harness owns the loop. The agents never touch this file: they only ever emit JSON actions,
// so pause / stop / kill work no matter what they "decide".
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { config as cfg } from '../config.js';
import { LLM } from '../sim/llm.js';
import { Sim } from '../sim/sim.js';
import { Store, saveSnapshot } from '../sim/store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGS = path.join(ROOT, 'logs');
const DATA = path.join(ROOT, 'data');   // every profile, the world and all state live here, inside the project
const resume = process.argv.includes('--resume');
fs.mkdirSync(LOGS, { recursive: true });
fs.writeFileSync(path.join(LOGS, 'pid'), String(process.pid));

// ---------- event log + fan-out ----------
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const logStream = fs.createWriteStream(path.join(LOGS, `events-${runId}.jsonl`), { flags: 'a' });
const clients = new Set();
const ring = [];
let seq = 0;

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(msg) { const s = JSON.stringify(msg); for (const ws of clients) if (ws.readyState === 1) ws.send(s); }

function emit(type, data = {}) {
  const ev = { seq: ++seq, tick: sim ? sim.tick : 0, type, ...data };
  logStream.write(JSON.stringify(ev) + '\n');
  if (type === 'block') return broadcast({ type: 'block', ...data });
  if (type === 'ledger') return broadcast({ type: 'ledger', ledger: data.ledger });
  if (type === 'prayers') return broadcast({ type: 'prayers', prayers: data.prayers });
  if (type === 'rulebook') return broadcast({ type: 'rulebook', rulebook: data });
  if (type === 'palette') return broadcast({ type: 'palette', blocks: data.blocks });
  if (type === 'outside') return broadcast({ type: 'outside', outside: data });
  if (type === 'council_state') return broadcast({ type: 'council', council: data });
  ev.day = sim ? sim.day() : 1;
  ring.push(ev); if (ring.length > 400) ring.shift();
  broadcast({ type: 'event', ev });
}

const llm = new LLM(cfg.llm);
const sim = new Sim(cfg, llm, emit);
// Hardware you give the realm (model servers, dials) is saved with the world, inside the data folder.
sim.modules.compute = { name: 'compute', serialize: () => ({ ...llm.config(), popCap: cfg.popCap }), restore: o => { llm.applyConfig(o); if (o.popCap) cfg.popCap = o.popCap; } };
let paused = false, speed = 1, waiting = false, stopping = false;

if (resume && fs.existsSync(path.join(DATA, 'meta.json'))) {
  sim.load(new Store(DATA, ROOT));
  emit('system', { text: `Resumed from checkpoint at tick ${sim.tick}.` });
} else {
  sim.init();
}

function status() {
  return { paused, speed, waiting, popCap: cfg.popCap, llm: { queue: llm.queue.length, inflight: llm.inflight, ...llm.stats }, compute: llm.snapshot() };
}
function tickMsg() { return { type: 'tick', snap: sim.snapshot(), status: status() }; }

function checkpoint() {
  saveSnapshot(DATA, ROOT, store => sim.save(store));
}

// ---------- tick loop ----------
function loop() {
  if (stopping) return;
  let delay = cfg.tickMs / speed;
  if (!paused) {
    // Time dilation: if the minds can't keep up, the world waits for them instead of letting people starve mid-thought.
    if (llm.queue.length > Math.max(3, sim.alive().length)) { waiting = true; delay = 150; }
    else {
      waiting = false;
      runTick();
    }
  }
  setTimeout(loop, delay);
}
function runTick() {
  try {
    sim.step();
    broadcast(tickMsg());
    if (sim.tick % cfg.checkpointEvery === 0) checkpoint();
  } catch (e) {
    paused = true;
    emit('system', { text: `Simulation error, paused: ${e.stack || e}` });
    console.error(e);
  }
}

// ---------- controls ----------
function control(cmd, arg, ws) {
  switch (cmd) {
    case 'pause': paused = true; break;
    case 'resume': paused = false; break;
    case 'step': if (paused) runTick(); break;
    case 'speed': speed = [0.5, 1, 2, 4, 8].includes(+arg) ? +arg : 1; break;
    case 'inspect': if (ws) send(ws, { type: 'detail', detail: sim.detail(+arg) }); return;
    // The human's voice. Works while paused too: agents hear it when time resumes.
    case 'god_say':
      if (arg && typeof arg === 'object' && typeof arg.text === 'string') sim.godSpeak({ to: arg.to, text: arg.text, replyTo: arg.replyTo });
      break;
    case 'god_ignore': sim.godIgnore(arg); break;
    // The God may expel an angel; like a Council expulsion it is permanent.
    case 'god_expel': sim.council.godExpel(arg); break;
    // The outside world is closed unless the human opens it: arg = { enabled, wikipedia, allow: [domains] }
    case 'net_set': if (arg && typeof arg === 'object') sim.net.set(arg); break;
    // Hardware: add or remove model servers, change their share of the work, turn the dials.
    case 'compute_add': if (arg && typeof arg === 'object') addHardware(arg); return;
    case 'compute_remove': if (!llm.remove(arg)) emit('system', { text: 'A realm needs at least one model server; that one cannot be removed.' }); break;
    case 'compute_set': if (arg && typeof arg === 'object') llm.patch(arg.id, arg); break;
    case 'dial':
      if (arg && typeof arg === 'object') {
        llm.setDials(arg);
        if (arg.popCap != null) cfg.popCap = Math.max(4, Math.min(80, Math.floor(+arg.popCap) || cfg.popCap));
      }
      break;
    // Permission for a brand new profession: arg = { id, grant, note }
    case 'god_profession':
      if (arg && typeof arg === 'object') sim.gm.decide(arg.id, !!arg.grant, typeof arg.note === 'string' ? arg.note : '');
      break;
    case 'checkpoint': checkpoint(); emit('system', { text: 'Checkpoint saved.' }); break;
    case 'stop': return shutdown('stop');
    case 'kill': return shutdown('kill');
    default: return;
  }
  broadcast(tickMsg());
}

async function addHardware(a) {
  try {
    const models = await llm.probe(a.url);
    const model = String(a.model || '').trim() || models[0] || '';
    const e = llm.add({ ...a, model });
    emit('system', { text: `Hardware added: "${e.name}" at ${e.url} (model ${model || 'default'}, ${e.concurrency} parallel, role ${e.role}).` });
  } catch (err) {
    emit('system', { text: `Could not add that server (${a.url}): ${err.message}. Is it running?` });
  }
  broadcast(tickMsg());
}

function shutdown(mode) {
  if (stopping) return;
  stopping = true; paused = true;
  llm.abortAll();                       // cancel every in-flight and queued model call
  if (mode === 'stop') { try { checkpoint(); } catch (e) { console.error(e); } }
  emit('system', { text: mode === 'stop' ? 'Stopped. State checkpointed; resume with: npm run resume' : 'KILLED. No checkpoint written.' });
  broadcast({ type: 'ended', mode });
  setTimeout(() => logStream.end(() => process.exit(mode === 'kill' ? 1 : 0)), 150);
  setTimeout(() => process.exit(mode === 'kill' ? 1 : 0), 1500).unref();
}
process.on('SIGINT', () => shutdown('stop'));
process.on('SIGTERM', () => shutdown('kill'));

// ---------- http + websocket (localhost only) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/ctl') {
    if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') { res.writeHead(415); return res.end(); }
    let body = '';
    req.on('data', d => { body += d; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try { const { cmd, arg } = JSON.parse(body); control(cmd, arg); res.writeHead(200); res.end('ok'); }
      catch { res.writeHead(400); res.end('bad'); }
    });
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  let base = path.join(ROOT, 'dashboard');
  if (rel.startsWith('/vendor/three/')) { base = path.join(ROOT, 'node_modules', 'three'); rel = rel.slice('/vendor/three'.length); }
  if (rel === '/' ) rel = '/index.html';
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base)) { res.writeHead(403); return res.end(); }
  serveFile(res, file);
});

const wss = new WebSocketServer({
  server,
  verifyClient: ({ origin }) => !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin),
});
wss.on('connection', ws => {
  clients.add(ws);
  const w = sim.world;
  send(ws, {
    ...tickMsg(), type: 'init', world: { sx: w.sx, sy: w.sy, sz: w.sz, data: w.toBase64() },
    ledger: sim.ledger.slice(-80), prayers: sim.prayers.slice(-60), roster: sim.roster(), events: ring, popHistory: sim.popHistory,
    cfg: { ticksPerDay: cfg.ticksPerDay, popCap: cfg.popCap },
    rulebook: sim.gm.publicState(), council: sim.council.state(), outside: sim.net.publicState(),
  });
  ws.on('message', raw => {
    try { const m = JSON.parse(raw); if (m && typeof m.cmd === 'string') control(m.cmd, m.arg, ws); } catch { /* ignore */ }
  });
  ws.on('close', () => clients.delete(ws));
});

setInterval(() => broadcast({ type: 'meta', roster: sim.roster(), popHistory: sim.popHistory }), 5000).unref();

server.listen(cfg.port, '127.0.0.1', () => {
  console.log(`\n  Realm of Possibilities: harness running`);
  console.log(`  Dashboard : http://127.0.0.1:${cfg.port}`);
  console.log(`  Model     : ${cfg.llm.url} (${cfg.llm.model})`);
  console.log(`  Event log : logs/events-${runId}.jsonl`);
  console.log(`  Stop      : Ctrl+C (checkpoints) | Kill: dashboard button or "npm run kill"\n`);
  loop();
});
