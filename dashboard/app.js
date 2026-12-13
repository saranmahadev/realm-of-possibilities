import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { initAngels } from './angels.js';
import { initCompute } from './compute.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------- state ----------------
const S = { outside: { enabled: false, wikipedia: true, allow: [], log: [] }, council: { seats: 7, angels: [], expelled: [], motions: [], effects: [], history: [] }, world: null, agents: new Map(), selected: null, roster: [], ledger: [], prayers: [], drafts: {}, godKey: '', rulebook: { items: {}, recipes: {}, professions: {}, requests: [], rulings: [], nodeTypes: {}, blocks: {} }, popHistory: [], events: [], status: null, snap: null, cfg: { ticksPerDay: 240 }, ended: false, detail: null };

// ---------------- three.js scene ----------------
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49;
function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

const COLORS = { 1: 0x5fa04a, 2: 0x7b5533, 3: 0x8d9097, 4: 0x3d7fd9, 5: 0xdccb8e, 6: 0x6e4b2a, 7: 0x2f8a3a, 9: 0xb0306a, 10: 0x4f7d38, 11: 0xc79a5c, 12: 0xcfc6b4 };
const FACES = [
  { d: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], s: 0.78 },
  { d: [-1, 0, 0], c: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], s: 0.72 },
  { d: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], s: 1.0 },
  { d: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], s: 0.5 },
  { d: [0, 0, 1], c: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], s: 0.88 },
  { d: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], s: 0.82 },
];
let solidMesh = null, waterMesh = null, worldDirty = false, remeshTimer = null;
const solidMat = new THREE.MeshBasicMaterial({ vertexColors: true });
const waterMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false });

const wget = (x, y, z) => {
  const w = S.world;
  if (x < 0 || z < 0 || y < 0 || x >= w.sx || z >= w.sz || y >= w.sy) return 0;
  return w.data[(y * w.sz + z) * w.sx + x];
};
function geometryFor(water) {
  const w = S.world, pos = [], col = [], idx = [];
  const c = new THREE.Color();
  for (let y = 0; y < w.sy; y++) for (let z = 0; z < w.sz; z++) for (let x = 0; x < w.sx; x++) {
    const b = wget(x, y, z);
    if (!b || (b === 4) !== water) continue;
    for (const f of FACES) {
      const n = wget(x + f.d[0], y + f.d[1], z + f.d[2]);
      if (water ? n !== 0 : (n !== 0 && n !== 4)) continue;
      c.setHex(COLORS[b] ?? 0xff00ff).multiplyScalar(f.s);
      const base = pos.length / 3;
      for (const k of f.c) { pos.push(x + k[0], y + k[1], z + k[2]); col.push(c.r, c.g, c.b); }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}
function rebuildWorld() {
  worldDirty = false;
  if (solidMesh) { scene.remove(solidMesh); solidMesh.geometry.dispose(); }
  if (waterMesh) { scene.remove(waterMesh); waterMesh.geometry.dispose(); }
  solidMesh = new THREE.Mesh(geometryFor(false), solidMat);
  waterMesh = new THREE.Mesh(geometryFor(true), waterMat);
  waterMesh.renderOrder = 1;
  scene.add(solidMesh, waterMesh);
}
function scheduleRemesh() { if (!remeshTimer) remeshTimer = setTimeout(() => { remeshTimer = null; rebuildWorld(); }, 120); }

// ---------------- agents in the scene ----------------
const agentGroup = new THREE.Group(); scene.add(agentGroup);
const ringGeo = new THREE.RingGeometry(0.45, 0.58, 24).rotateX(-Math.PI / 2);
const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false }));
ring.renderOrder = 5; ring.visible = false; scene.add(ring);

function textSprite(text, { font = '600 28px system-ui', w = 256, h = 64, bg = 'rgba(15,18,24,.72)', fg = '#fff', scaleX = 2.2, lines = 1 } = {}) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = bg; g.beginPath(); g.roundRect(2, 2, w - 4, h - 4, 12); g.fill();
  g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  const arr = Array.isArray(text) ? text : [text];
  arr.forEach((t, i) => g.fillText(t, w / 2, h / 2 + (i - (arr.length - 1) / 2) * 30));
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(scaleX, scaleX * h / w, 1); sp.renderOrder = 10;
  return sp;
}
function wrap(text, n) {
  const words = String(text).split(' '), out = []; let line = '';
  for (const w of words) { if ((line + ' ' + w).trim().length > n) { out.push(line.trim()); line = w; } else line += ' ' + w; }
  if (line.trim()) out.push(line.trim());
  return out.slice(0, 4);
}
function makeAgent(b) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.36), new THREE.MeshBasicMaterial({ color: b.color }));
  body.position.y = 0.45;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.38, 0.38), new THREE.MeshBasicMaterial({ color: 0xf1d3b0 }));
  head.position.y = 1.0;
  const shell = new THREE.Group(); shell.add(body, head); g.add(shell);
  body.userData.id = head.userData.id = b.id;
  const label = textSprite(`${b.name} · G${b.gen}`, { w: 256, h: 56, scaleX: 2.8 }); label.position.y = 1.65; g.add(label);
  agentGroup.add(g);
  return { id: b.id, group: g, shell, label, bubble: null, bubbleText: null, target: new THREE.Vector3(), first: true, labelKey: `${b.name}|${b.gen}` };
}
function updateAgents(list) {
  const seen = new Set();
  for (const b of list) {
    seen.add(b.id);
    let a = S.agents.get(b.id);
    if (!a) { a = makeAgent(b); S.agents.set(b.id, a); }
    a.b = b;
    a.target.set(b.x + 0.5, b.y + 1, b.z + 0.5);
    if (a.first) { a.group.position.copy(a.target); a.first = false; }
    const s = (b.adult ? 1 : 0.62) * 1.5; a.shell.scale.setScalar(s); a.label.position.y = 0.6 + 1.05 * s;
    if (a.bubbleText !== b.say) {
      if (a.bubble) { a.group.remove(a.bubble); a.bubble.material.map.dispose(); a.bubble = null; }
      a.bubbleText = b.say;
      if (b.say) {
        a.bubble = textSprite(wrap(b.say, 30), { font: '500 24px system-ui', w: 512, h: 140, bg: 'rgba(250,250,245,.92)', fg: '#111', scaleX: 4.2 });
        a.bubble.position.y = 3.6; a.group.add(a.bubble);
      }
    }
  }
  for (const [id, a] of S.agents) if (!seen.has(id)) { agentGroup.remove(a.group); S.agents.delete(id); if (S.selected === id) selectAgent(null); }
}
renderer.domElement.addEventListener('pointerdown', e => { S.down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!S.down || Math.hypot(e.clientX - S.down[0], e.clientY - S.down[1]) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects(agentGroup.children.flatMap(g => g.children[0].children), false);
  if (hits.length) selectAgent(hits[0].object.userData.id, true);
});

const computeUI = initCompute({ S, $, esc, send: (c, a) => send(c, a) });
const angelsUI = initAngels({ THREE, scene, S, $, esc, send: (c, a) => send(c, a), textSprite });

function lighting(tod) {
  const day = 0.5 + 0.5 * Math.cos((tod - 0.35) * Math.PI * 2);   // 1 at midday, 0 at deep night
  const k = 0.42 + 0.58 * day;
  solidMat.color.setScalar(k); waterMat.color.setScalar(k);
  scene.background = new THREE.Color().setHex(0x0a0f1e).lerp(new THREE.Color(0x8ec5ff), day);
}

let lastT = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  for (const a of S.agents.values()) {
    const d = a.group.position.distanceTo(a.target);
    if (d > 4) a.group.position.copy(a.target); else a.group.position.lerp(a.target, 1 - Math.pow(0.0008, dt));
    a.shell.position.y = d > 0.05 ? Math.abs(Math.sin(now / 90)) * 0.07 : 0;
  }
  const sel = S.agents.get(S.selected);
  ring.visible = !!sel;
  if (sel) { ring.position.set(sel.group.position.x, sel.group.position.y + 0.05, sel.group.position.z); if (S.follow) controls.target.lerp(sel.group.position, 0.08); }
  angelsUI.animate(now);
  controls.update(); renderer.render(scene, camera); requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------- networking ----------------
let ws;
function connect() {
  ws = new WebSocket(`ws://${location.host}`);
  ws.onopen = () => { $('state').textContent = 'connected'; };
  ws.onclose = () => { if (!S.ended) { $('state').textContent = 'offline'; $('state').className = 'chip dead'; setTimeout(connect, 1500); } };
  ws.onmessage = ev => handle(JSON.parse(ev.data));
}
const send = (cmd, arg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ cmd, arg })); };

function handle(m) {
  switch (m.type) {
    case 'init': {
      S.world = { sx: m.world.sx, sy: m.world.sy, sz: m.world.sz, data: Uint8Array.from(atob(m.world.data), c => c.charCodeAt(0)) };
      S.cfg = m.cfg; S.roster = m.roster; S.ledger = m.ledger; S.prayers = m.prayers || []; S.rulebook = m.rulebook || S.rulebook; S.council = m.council || S.council; S.outside = m.outside || S.outside; applyPalette(); angelsUI.renderEffects(); S.popHistory = m.popHistory; S.events = m.events.slice();
      for (const a of S.agents.values()) agentGroup.remove(a.group); S.agents.clear();
      if (!S.cameraSet) { camera.position.set(m.world.sx * 0.5 + 20, 34, m.world.sz * 0.5 + 42); controls.target.set(m.world.sx / 2, 6, m.world.sz / 2); S.cameraSet = true; }
      rebuildWorld(); renderFeed(true); applyTick(m); renderSociety(); renderGod(); angelsUI.render();
      break;
    }
    case 'tick': applyTick(m); break;
    case 'block': if (S.world) { const w = S.world; w.data[(m.y * w.sz + m.z) * w.sx + m.x] = m.b; scheduleRemesh(); } break;
    case 'event': S.events.push(m.ev); if (S.events.length > 400) S.events.shift(); addFeed(m.ev); if (['birth', 'death'].includes(m.ev.type)) renderSociety(); break;
    case 'ledger': S.ledger = m.ledger; renderSociety(); break;
    case 'prayers': S.prayers = m.prayers; renderGod(); break;
    case 'rulebook': S.rulebook = m.rulebook; renderGod(); if (S.tabNow === 'rules') renderRules(); break;
    case 'palette': S.rulebook.blocks = m.blocks; applyPalette(); scheduleRemesh(); break;
    case 'outside': S.outside = m.outside; if (S.tabNow === 'compute') computeUI.render(); break;
    case 'council': S.council = m.council; angelsUI.renderEffects(); if (S.tabNow === 'angels') angelsUI.render(); break;
    case 'meta': S.roster = m.roster; S.popHistory = m.popHistory; renderPeople(); renderSociety(); break;
    case 'detail': S.detail = m.detail; renderAgent(); break;
    case 'ended': S.ended = true; $('overlayText').innerHTML = m.mode === 'kill' ? '<b style="color:var(--bad)">KILLED</b><br><span style="color:var(--dim)">All model calls aborted. Nothing saved.</span>' : '<b>Stopped</b><br><span style="color:var(--dim)">State saved. Resume with <code>npm run resume</code>.</span>'; $('overlay').classList.add('on'); $('state').textContent = m.mode === 'kill' ? 'killed' : 'stopped'; $('state').className = 'chip dead'; break;
  }
}

function applyTick(m) {
  S.snap = m.snap; S.status = m.status;
  updateAgents(m.snap.agents);
  computeUI.tick();
  angelsUI.updateOrbs(m.snap.angels || []);
  lighting(m.snap.tod);
  const st = m.status;
  $('state').textContent = st.paused ? 'PAUSED' : st.waiting ? 'WAITING FOR MINDS' : 'RUNNING';
  $('state').className = 'chip ' + (st.paused ? 'paused' : st.waiting ? 'wait' : 'run');
  $('btnPause').textContent = st.paused ? 'Resume' : 'Pause'; $('btnStep').disabled = !st.paused;
  $('speed').value = String(st.speed);
  const tod = ['morning', 'afternoon', 'evening', 'night'][m.snap.tod < 0.25 ? 0 : m.snap.tod < 0.55 ? 1 : m.snap.tod < 0.75 ? 2 : 3];
  $('clock').textContent = `Day ${m.snap.day} · ${tod} · tick ${m.snap.tick}`;
  $('llm').textContent = `model: ${st.llm.inflight} busy / ${st.llm.queue} queued · ${Math.round(st.llm.avgMs)} ms avg${st.llm.err ? ` · ${st.llm.err} errors` : ''}`;
  $('popcount').textContent = `(${m.snap.pop} alive)`;
  renderPeople();
  if (S.tabNow !== 'god' || !S.godKey) renderGod(); else if (m.snap.agents.map(b => b.id).join(',') !== S.godKey) renderGod();
  if (S.tabNow === 'society' && m.snap.tick % 10 === 0) renderSociety();
}

// ---------------- people list ----------------
const need = (v, c) => `<span class="bar"><i style="width:${v}%;background:${c}"></i></span>`;
function renderPeople() {
  if (!S.snap) return;
  const el = $('people');
  const alive = [...S.snap.agents].sort((a, b) => a.gen - b.gen || a.id - b.id);
  const dead = S.roster.filter(r => !r.alive);
  el.innerHTML = alive.map(b => `
    <div class="person ${S.selected === b.id ? 'sel' : ''}" data-id="${b.id}">
      <span class="dot" style="background:${b.color}"></span>
      <div><span class="pname">${esc(b.name)}</span> <span class="pmeta">${b.sex === 'female' ? '♀' : '♂'} G${b.gen} · ${b.age}d${b.adult ? '' : ' child'}${b.expecting ? ' · expecting' : ''}</span>${b.role ? `<div class="pmeta" style="color:var(--accent)">${esc(b.role)}</div>` : ''}
        <div class="pmeta">${esc(b.act)}${b.trades && b.trades.length ? ' · ' + esc(b.trades.join(', ')) : ''}</div>
        <div class="bars">${need(b.needs.hunger, '#e0a458')}${need(b.needs.thirst, '#5aa9f0')}${need(b.needs.energy, '#9b8cf0')}${need(b.needs.social, '#e86fa7')}${need(b.needs.health, '#5fcf80')}</div>
      </div></div>`).join('') +
    (dead.length ? `<h2 style="padding-left:6px">Departed</h2>` + dead.map(r => `<div class="person" data-id="${r.id}"><span class="dot" style="background:${r.color};opacity:.4"></span><div><span class="pname" style="color:var(--dim)">${esc(r.name)}</span> <span class="pmeta">G${r.gen} · ${esc(r.cause || '')}${r.angel ? ' · ✦ angel' : ''}${r.erased ? ' · erased' : ''}</span></div></div>`).join('') : '');
}
$('people').addEventListener('click', e => { const p = e.target.closest('.person'); if (p) selectAgent(+p.dataset.id, true); });

function selectAgent(id, openTab) {
  S.selected = id; S.detail = null;
  if (id != null) { send('inspect', id); if (openTab) showTab('agent'); }
  renderPeople(); renderAgent();
}
setInterval(() => { if (S.selected != null) send('inspect', S.selected); }, 1000);

// ---------------- feed ----------------
const SPEECH = new Set(['say']), THOUGHTS = new Set(['thought', 'angel_thought']);
function evHTML(e) {
  const d = Math.floor(e.tick / (S.cfg.ticksPerDay || 240)) + 1, t = `<span class="t">D${d}·${e.tick}</span>`;
  const ang = angelsUI.eventHTML(e, t); if (ang) return ang;
  switch (e.type) {
    case 'say': return `<div class="ev say">${t}<b>${esc(e.from)}</b> → ${esc(e.to)}: “${esc(e.text)}”</div>`;
    case 'thought': return `<div class="ev thought">${t}<b>${esc(e.name)}</b> thinks: ${esc(e.text)} <small>(${esc(e.action)})</small></div>`;
    case 'birth': return `<div class="ev birth">${t}<b>${esc(e.name)}</b> is born (generation ${e.gen}) to ${esc(e.parents.join(' & '))}.<div class="quote">${esc(e.identity)}</div></div>`;
    case 'death': return `<div class="ev death">${t}<b>${esc(e.name)}</b> died of ${esc(e.cause)} at ${e.age} days (generation ${e.gen}).</div>`;
    case 'declare': return `<div class="ev declare">${t}<b>${esc(e.by)}</b> declares a ${esc(e.kind)} #${e.id}: “${esc(e.text)}”</div>`;
    case 'vote': return `<div class="ev">${t}<b>${esc(e.by)}</b> ${e.support ? 'endorses' : 'opposes'} #${e.id}${e.status === 'repealed' ? ' — repealed' : ''}</div>`;
    case 'build': return `<div class="ev">${t}<b>${esc(e.by)}</b> built a ${esc(e.block)} block at (${e.x},${e.z}).</div>`;
    case 'give': return `<div class="ev">${t}<b>${esc(e.from)}</b> gave ${e.qty} ${esc(e.item)} to ${esc(e.to)}.</div>`;
    case 'propose': return `<div class="ev">${t}<b>${esc(e.from)}</b> asks ${esc(e.to)} to have a child.</div>`;
    case 'pregnant': return `<div class="ev birth">${t}${esc(e.mother)} and ${esc(e.father)} are expecting a child.</div>`;
    case 'identity': return `<div class="ev">${t}<b>${esc(e.name)}</b> rewrote who they are: <div class="quote">${esc(e.text)}</div></div>`;
    case 'lesson': return `<div class="ev">${t}<b>${esc(e.name)}</b> learned: “${esc(e.text)}”</div>`;
    case 'other': return `<div class="ev">${t}<b>${esc(e.name)}</b>: ${esc(e.text)}</div>`;
    case 'founding': return `<div class="ev birth">${t}Adam and Eve have decided the characters of their ${e.sheets.length} children:<div class="quote">${e.sheets.map(s => `<b>${esc(s.name)}</b> (${s.sex === 'female' ? '♀' : '♂'}) — ${esc(s.temperament)}; values ${esc(s.values)}`).join('<br>')}</div></div>`;
    case 'ruling': return `<div class="ev"><span class="t">D${d}·${e.tick}</span><b>Game Master</b> on <b>${esc(e.by)}</b>'s “${esc(e.text)}”: <span class="v-${esc(e.verdict)}">${esc(e.verdict.replace('_', ' '))}</span> — ${esc(e.reason)}</div>`;
    case 'craft': return `<div class="ev">${t}<b>${esc(e.by)}</b> made ${esc(e.got)} (${esc(e.recipe)}).</div>`;
    case 'invention': return `<div class="ev birth">${t}<b>${esc(e.by)}</b> invented: <b>${esc(e.item)}</b> (${esc(e.kind)}).</div>`;
    case 'discovery': return `<div class="ev birth">${t}<b>${esc(e.by)}</b> discovered a new resource: <b>${esc(e.what)}</b>.</div>`;
    case 'profession_request': return `<div class="ev prayer">${t}<b>${esc(e.by)}</b> asks the sky for a new calling: <b>${esc(e.profession)}</b> — “${esc(e.why)}”</div>`;
    case 'profession_decision': return `<div class="ev god">${t}The calling of <b>${esc(e.profession)}</b> was ${e.granted ? 'granted to' : 'refused to'} <b>${esc(e.by)}</b>.${e.note ? ' “' + esc(e.note) + '”' : ''}</div>`;
    case 'profession': return `<div class="ev">${t}<b>${esc(e.name)}</b> ${esc(e.how)} the trade of <b>${esc(e.profession)}</b>.</div>`;
    case 'teach': return `<div class="ev">${t}<b>${esc(e.from)}</b> taught <b>${esc(e.to)}</b> how to make ${esc(e.recipe)}.</div>`;
    case 'share_map': return `<div class="ev">${t}<b>${esc(e.from)}</b> shared what they know of the land with <b>${esc(e.to)}</b>.</div>`;
    case 'prayer': return `<div class="ev prayer">${t}🙏 <b>${esc(e.by)}</b> calls to the sky: “${esc(e.text)}”</div>`;
    case 'god_say': return `<div class="ev god">${t}<b>The Voice</b> → ${esc(e.to)}${e.replyTo ? ' (answering a call)' : ''}: “${esc(e.text)}”</div>`;
    case 'god_ignore': return `<div class="ev" style="color:var(--dim)">${t}The sky stayed silent to ${esc(e.by)}.</div>`;
    case 'role': return `<div class="ev">${t}<b>${esc(e.name)}</b> takes the role “${esc(e.role)}”.</div>`;
    case 'system': return `<div class="ev system">${t}${esc(e.text)}</div>`;
    case 'llm_error': return `<div class="ev llm_error">${t}model error (${esc(e.where)}): ${esc(e.error)}</div>`;
    case 'garbled': return `<div class="ev garbled">${t}${esc(e.name)}'s reply was unreadable.</div>`;
    default: return '';
  }
}
function visible(e) {
  if (SPEECH.has(e.type)) return $('fSpeech').checked;
  if (THOUGHTS.has(e.type)) return $('fThoughts').checked;
  return $('fEvents').checked;
}
function addFeed(e) {
  if (!visible(e)) return;
  const html = evHTML(e); if (!html) return;
  const feed = $('feed'); feed.insertAdjacentHTML('afterbegin', html);
  while (feed.children.length > 250) feed.lastChild.remove();
}
function renderFeed() { $('feed').innerHTML = ''; for (const e of S.events) addFeed(e); }
for (const id of ['fSpeech', 'fEvents', 'fThoughts']) $(id).addEventListener('change', renderFeed);

// ---------------- agent inspector ----------------
function renderAgent() {
  const el = $('tab-agent'), d = S.detail;
  if (S.selected == null) { el.innerHTML = '<div class="empty">Click a person in the list or in the world.</div>'; return; }
  if (!d) { el.innerHTML = '<div class="empty">Loading…</div>'; return; }
  const keepScroll = el.scrollTop;
  const n = d.needs, bar = (k, c) => `<div class="kv"><span>${k}</span><span><span class="bar" style="display:block"><i style="width:${n[k]}%;background:${c}"></i></span></span></div>`;
  const trust = Object.entries(d.trust).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="pill">${esc(k)} ${v > 0 ? '+' : ''}${v}</span>`).join('');
  el.innerHTML = `
    <div class="sec"><div style="font-size:16px;font-weight:700"><span class="dot" style="display:inline-block;background:${d.color};margin-right:6px"></span>${esc(d.name)} <span class="pmeta">${d.sex === 'female' ? '♀' : '♂'} generation ${d.gen}</span></div>
      <div class="pmeta">${d.alive ? `${d.age} of ~${d.lifespanDays} days · ${esc(d.act)}` : `died of ${esc(d.cause)}`}${d.parents.length ? ` · child of ${esc(d.parents.join(' & '))}` : ' · a founder'}${d.children.length ? ` · children: ${esc(d.children.join(', '))}` : ''}</div>
      <label style="color:var(--dim);font-size:11px"><input type="checkbox" id="follow" ${S.follow ? 'checked' : ''}> follow camera</label></div>
    <div class="sec"><h3>Needs</h3>${bar('hunger', '#e0a458')}${bar('thirst', '#5aa9f0')}${bar('energy', '#9b8cf0')}${bar('social', '#e86fa7')}${bar('health', '#5fcf80')}
      <div class="pmeta" style="margin-top:4px">carrying: ${Object.entries(d.inv).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'} · built ${d.built} blocks</div></div>
    <div class="sec"><h3>Role they chose</h3>${d.role ? `<b>${esc(d.role)}</b>` : '<span class="pmeta">none yet</span>'}${d.roleHistory.length > 1 ? `<div class="pmeta">before: ${esc(d.roleHistory.slice(0, -1).map(r => r.role).join(' → '))}</div>` : ''}<div class="pmeta">called to the sky ${d.sky.calls}× · answered ${d.sky.answered}×</div></div>
    <div class="sec"><h3>Trades &amp; know-how</h3>
      ${d.trades.length ? d.trades.map(t => `<span class="pill">${esc(t)}</span>`).join('') : '<span class="pmeta">no trade</span>'}
      <div>${d.knows.map(k => `<span class="pill" title="practised ${k.xp}×">${esc(k.name)}${k.xp >= 5 ? ' ★' : ''}</span>`).join('') || '<span class="pmeta">knows how to make nothing special yet</span>'}</div></div>
    <div class="sec"><h3>Mind &amp; profile</h3><div class="pmeta">explored ${d.explored}% of the island · ${d.memoryCount} memories kept · profile folder: <code>${esc(d.folder)}</code></div>
      ${d.journal.length ? d.journal.map(j => `<div class="quote">📝 ${esc(j.text)}</div>`).join('') : ''}</div>
    <div class="sec"><h3>Who they are now</h3><div class="quote">${esc(d.identity)}</div>
      ${d.identityHistory.length > 1 ? `<div class="pmeta">identity rewritten ${d.identityHistory.length - 1}× · at birth: <i>${esc(d.identityHistory[0].text.slice(0, 160))}</i></div>` : ''}</div>
    ${d.lessons.length ? `<div class="sec"><h3>Lessons</h3>${d.lessons.map(l => `<div class="quote">${esc(l)}</div>`).join('')}</div>` : ''}
    ${trust ? `<div class="sec"><h3>Trust</h3>${trust}</div>` : ''}
    <div class="sec"><h3>Recent thoughts</h3>${d.thoughts.slice().reverse().map(t => `<div class="quote"><small style="color:var(--dim)">t${t.t}</small> ${esc(t.text)}<br><small style="color:var(--dim)">${esc(JSON.stringify(t.action))}</small></div>`).join('') || '<span class="pmeta">none yet</span>'}</div>
    <div class="sec"><h3>Memory</h3>${d.memories.slice().reverse().map(m => `<div class="pmeta">t${m.t} · ${esc(m.text)}</div>`).join('')}</div>`;
  el.scrollTop = keepScroll;
}
$('tab-agent').addEventListener('change', e => { if (e.target.id === 'follow') S.follow = e.target.checked; });

// ---------------- society tab ----------------
function renderSociety() {
  const el = $('tab-society'), sn = S.snap; if (!sn) return;
  const byGen = {}; for (const r of S.roster) { (byGen[r.gen] ||= []).push(r); }
  el.innerHTML = `
    <div class="sec"><div class="stats">
      <div class="stat"><b>${sn.pop}</b><span>alive</span></div><div class="stat"><b>${sn.births}</b><span>born</span></div>
      <div class="stat"><b>${sn.deaths}</b><span>died</span></div><div class="stat"><b>${sn.maxGen}</b><span>generation</span></div></div>
      <canvas id="chart" width="720" height="180"></canvas></div>
    <div class="sec"><h3>Roles people invented</h3>${rolesHTML()}</div>
    <div class="sec"><h3>Declared by the community (${S.ledger.filter(l => l.status === 'active').length} active)</h3>
      ${S.ledger.slice().reverse().map(l => `<div class="ledger ${l.status}"><b>#${l.id} ${esc(l.kind)}</b> by ${esc(l.byName)} <span class="pmeta">· ${l.for.length} for / ${l.against.length} against${l.status === 'repealed' ? ' · repealed' : ''}</span><br>${esc(l.text)}</div>`).join('') || '<span class="pmeta">Nothing declared yet. They have not yet organized themselves.</span>'}</div>
    <div class="sec"><h3>Generations</h3>${Object.keys(byGen).sort((a, b) => a - b).map(g => `<div style="margin-bottom:6px"><span class="pmeta">Generation ${g}</span><br>${byGen[g].map(r => `<span class="pill" style="${r.alive ? '' : 'opacity:.45;text-decoration:line-through'}" title="${esc(r.parents.join(' & '))}">${esc(r.name)}</span>`).join('')}</div>`).join('')}</div>`;
  drawChart();
}
function rolesHTML() {
  const by = {};
  for (const b of S.snap.agents) if (b.role) (by[b.role.toLowerCase()] ||= { role: b.role, who: [] }).who.push(b.name);
  const rows = Object.values(by).sort((a, b) => b.who.length - a.who.length);
  const none = S.snap.agents.filter(b => !b.role).length;
  return (rows.map(r => `<span class="pill" title="${esc(r.who.join(', '))}"><b>${esc(r.role)}</b> × ${r.who.length}</span>`).join('') || '<span class="pmeta">Nobody has taken a role yet.</span>') + (none ? `<div class="pmeta">${none} with no role</div>` : '');
}
function drawChart() {
  const cv = $('chart'); if (!cv) return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, h = S.popHistory;
  g.clearRect(0, 0, W, H);
  if (h.length < 2) { g.fillStyle = '#8b93a5'; g.font = '20px system-ui'; g.fillText('population over time…', 10, 30); return; }
  const maxP = Math.max(8, ...h.map(p => p.pop)), t0 = h[0].tick, t1 = h[h.length - 1].tick || 1;
  const X = t => 8 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 16), Y = v => H - 18 - (v / maxP) * (H - 32);
  g.strokeStyle = '#2a3140'; g.lineWidth = 1; g.beginPath(); g.moveTo(8, H - 18); g.lineTo(W - 8, H - 18); g.stroke();
  g.strokeStyle = '#6cb6ff'; g.lineWidth = 3; g.beginPath(); h.forEach((p, i) => i ? g.lineTo(X(p.tick), Y(p.pop)) : g.moveTo(X(p.tick), Y(p.pop))); g.stroke();
  g.fillStyle = '#8b93a5'; g.font = '18px system-ui'; g.fillText(`population (max ${maxP})`, 10, 18);
  let last = -1; h.forEach(p => { if (p.maxGen !== last) { last = p.maxGen; g.strokeStyle = '#5fcf8080'; g.beginPath(); g.moveTo(X(p.tick), 24); g.lineTo(X(p.tick), H - 18); g.stroke(); g.fillStyle = '#5fcf80'; g.fillText('G' + p.maxGen, X(p.tick) + 3, 34); } });
}

// ---------------- palette + Rulebook ----------------
function applyPalette() {
  for (const b of Object.values(S.rulebook.blocks || {})) COLORS[b.id] = parseInt(String(b.color).slice(1), 16);
}
function renderRules() {
  const el = $('tab-rules'), R = S.rulebook;
  const profs = Object.values(R.professions), recs = Object.values(R.recipes), items = Object.values(R.items), res = Object.values(R.nodeTypes);
  const props = i => Object.entries(i.props || {}).filter(([k]) => k !== 'block').map(([k, v]) => k + ' ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(', ');
  el.innerHTML = `
    <div class="sec"><h3>Trades that exist (${profs.length})</h3>${profs.map(p => `<div class="card"><b>${esc(p.name)}</b> <span class="pmeta">· ${p.holders.length} practising · “${esc(p.desc)}”</span></div>`).join('') || '<span class="pmeta">None yet. A new trade exists only once you grant it.</span>'}</div>
    <div class="sec"><h3>Recipes the world has learned (${recs.length})</h3>${recs.map(r => `<div class="card"><b>${esc(r.name)}</b> ${r.profession ? `<span class="pill">${esc(r.profession)}</span>` : ''}<div class="pmeta">${esc(Object.entries(r.needs).map(([k, v]) => v + ' ' + k).join(', ') || 'nothing')} → ${esc(Object.entries(r.yields).map(([k, v]) => v + ' ' + k).join(', '))} · ${r.time} ticks · first by ${esc(r.by)} · made ${r.uses}×</div></div>`).join('') || '<span class="pmeta">Nothing yet. Rulings are saved here the first time something new is tried.</span>'}</div>
    <div class="sec"><h3>Items invented (${items.length})</h3>${items.map(i => `<span class="pill" title="${esc(i.desc)} — ${esc(props(i))}"><b>${esc(i.name)}</b> ${esc(i.kind)}</span>`).join('') || '<span class="pmeta">none yet</span>'}</div>
    <div class="sec"><h3>New resources found (${res.length})</h3>${res.map(r => `<span class="pill">${esc(r.type)} · ${esc(r.where)}</span>`).join('') || '<span class="pmeta">none yet</span>'}</div>
    <div class="sec"><h3>Recent rulings</h3>${R.rulings.slice().reverse().map(r => `<div class="card"><b>${esc(r.by)}</b>: “${esc(r.text)}” <span class="v-${esc(r.verdict)}">${esc(r.verdict.replace('_', ' '))}</span><div class="pmeta">${esc(r.reason)}</div></div>`).join('') || '<span class="pmeta">none yet</span>'}</div>`;
}

// ---------------- God tab ----------------
function renderRequests() {
  const open = S.rulebook.requests.filter(r => r.status === 'open');
  const ae = document.activeElement, fid = ae && ae.dataset ? ae.dataset.note : null, caret = fid ? ae.selectionStart : 0;
  $('requests').innerHTML = open.map(r => `<div class="prayer open" data-rid="${r.id}">
      <div><b>${esc(r.byName)}</b> wants to become a <b>${esc(r.profession)}</b></div><div class="quote">${esc(r.why)}</div>
      <textarea rows="1" data-note="${r.id}" placeholder="Optional message to them…">${esc(S.drafts['n' + r.id] || '')}</textarea>
      <div class="row"><button data-decide="grant" data-id="${r.id}">Grant</button><button data-decide="deny" data-id="${r.id}">Deny</button></div></div>`).join('') || '<div class="empty">No one is asking for a new calling.</div>';
  if (fid) { const t = $('requests').querySelector(`[data-note="${fid}"]`); if (t) { t.focus(); t.setSelectionRange(caret, caret); } }
  return open.length;
}
$('requests').addEventListener('input', e => { if (e.target.dataset.note) S.drafts['n' + e.target.dataset.note] = e.target.value; });
$('requests').addEventListener('click', e => {
  const b = e.target.closest('button[data-decide]'); if (!b) return;
  const id = +b.dataset.id, note = (S.drafts['n' + id] || '').trim(); delete S.drafts['n' + id];
  send('god_profession', { id, grant: b.dataset.decide === 'grant', note });
});
function renderGod() {
  const open = S.prayers.filter(p => p.status === 'open').length + renderRequests();
  $('godBadge').textContent = open || '';
  document.title = (open ? `(${open}) ` : '') + 'Realm of Possibilities';
  // target list: rebuild only when the set of living people changes, so a half-typed choice is not lost
  const people = S.snap ? S.snap.agents : [];
  const key = people.map(b => b.id).join(',');
  if (key !== S.godKey) {
    const cur = $('godTo').value; S.godKey = key;
    $('godTo').innerHTML = '<option value="all">Everyone</option>' + people.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
    if ([...$('godTo').options].some(o => o.value === cur)) $('godTo').value = cur;
  }
  const list = S.prayers.slice().sort((a, b) => (b.status === 'open') - (a.status === 'open') || b.id - a.id);
  const ae = document.activeElement, focusId = ae && ae.dataset ? ae.dataset.reply : null, caret = focusId ? ae.selectionStart : 0;
  const day = t => Math.floor(t / (S.cfg.ticksPerDay || 240)) + 1;
  $('prayers').innerHTML = list.map(p => `<div class="prayer ${p.status}" data-id="${p.id}">
      <div><b>${esc(p.byName)}</b> <small style="color:var(--dim)">day ${day(p.tick)}</small> <span class="pill">${p.status}</span></div>
      <div class="quote">${esc(p.text)}</div>
      ${p.status === 'open' ? `<textarea rows="2" data-reply="${p.id}" placeholder="Answer, or leave them waiting…">${esc(S.drafts[p.id] || '')}</textarea>
        <div class="row"><button data-act="answer" data-id="${p.id}">Answer</button><button data-act="ignore" data-id="${p.id}">Ignore</button></div>` : ''}
      ${p.status === 'answered' ? `<div class="quote" style="color:#ffe9a8">The Voice: ${esc(p.reply)}</div>` : ''}
    </div>`).join('') || '<div class="empty">Nobody has called to the sky yet. You may still speak first.</div>';
  if (focusId) { const t = $('prayers').querySelector(`[data-reply="${focusId}"]`); if (t) { t.focus(); t.setSelectionRange(caret, caret); } }
}
$('prayers').addEventListener('input', e => { if (e.target.dataset.reply) S.drafts[e.target.dataset.reply] = e.target.value; });
$('prayers').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const id = +b.dataset.id;
  if (b.dataset.act === 'ignore') return send('god_ignore', id);
  const text = (S.drafts[id] || '').trim(); if (!text) return;
  delete S.drafts[id]; send('god_say', { replyTo: id, text });
});
$('godSend').onclick = () => {
  const text = $('godText').value.trim(); if (!text) return;
  const to = $('godTo').value; send('god_say', { to: to === 'all' ? 'all' : +to, text }); $('godText').value = '';
};

// ---------------- tabs + controls ----------------
function showTab(name) {
  S.tabNow = name;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === name);
  $('tab-feed').style.display = name === 'feed' ? 'flex' : 'none';
  $('tab-agent').style.display = name === 'agent' ? 'block' : 'none';
  $('tab-society').style.display = name === 'society' ? 'block' : 'none';
  $('tab-god').style.display = name === 'god' ? 'flex' : 'none';
  $('tab-rules').style.display = name === 'rules' ? 'block' : 'none';
  $('tab-angels').style.display = name === 'angels' ? 'block' : 'none';
  $('tab-compute').style.display = name === 'compute' ? 'block' : 'none';
  if (name === 'society') renderSociety(); if (name === 'agent') renderAgent(); if (name === 'god') renderGod(); if (name === 'rules') renderRules(); if (name === 'angels') angelsUI.render(); if (name === 'compute') computeUI.render();
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showTab(t.dataset.tab));
S.tabNow = 'feed';
{ const t = new URLSearchParams(location.search).get('tab'); if (['feed', 'agent', 'society', 'rules', 'angels', 'compute', 'god'].includes(t)) showTab(t); }

$('btnPause').onclick = () => send(S.status?.paused ? 'resume' : 'pause');
$('btnStep').onclick = () => send('step');
$('speed').onchange = e => send('speed', +e.target.value);
$('btnStop').onclick = () => send('stop');
$('btnKill').onclick = () => {
  send('kill');
  fetch('/api/ctl', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: 'kill' }) }).catch(() => {});
};
addEventListener('keydown', e => { if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return; if (e.code === 'Space') { e.preventDefault(); $('btnPause').click(); } });

connect();
