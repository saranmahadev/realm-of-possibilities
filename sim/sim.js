import { generateWorld, World, B } from './world.js';
import { RNG } from './rng.js';
import { Memory, words } from './memory.js';
import { b64, unb64, safeName } from './store.js';
import { GameMaster } from './gm.js';
import { Council } from './council.js';
import { Outside } from './net.js';
import { parseJSON } from './llm.js';
import {
  FALLBACK_SHEETS, identityText, systemPrompt, thinkPrompt, reflectPrompt, foundingPrompt, childPrompt,
} from './mind.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const isAll = s => /^(all|everyone|everybody|any|anyone|nearby|group)$/i.test(s);

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
const colorFor = name => {
  let h = 7; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return '#' + hslToHex(h, 62, 56);
};

export class Sim {
  // emit(type, data) is how the sim talks to the outside world (log + dashboard).
  constructor(cfg, llm, emit) {
    this.cfg = cfg; this.llm = llm; this.emit = emit;
    this.rng = new RNG(cfg.world.seed ^ 0x9e3779b9);
    this.tick = 0;
    this.agents = [];
    this.nextId = 1;
    this.ledger = [];
    this.nextLedgerId = 1;
    this.pregnancies = [];
    this.founding = { ready: false, sheets: [], nextTick: 0, parents: [] };
    this.prayers = [];          // calls to the sky; the human (God) answers, ignores, or never looks
    this.nextPrayerId = 1;
    this.popHistory = [];
    this.stats = { births: 0, deaths: 0 };
    this.world = null;
    this.memory = new Memory(this);
    this.modules = {};          // optional subsystems (rulebook, council, ...) that save themselves: { name, serialize(), restore(o) }
    this.gm = new GameMaster(this);
    this.modules.rulebook = this.gm;
    this.council = new Council(this);
    this.modules.council = this.council;
    this.net = new Outside(this);
    this.modules.outside = this.net;
  }
  regrowMult() { return this.council.m.regrow; }    // how fast plants regrow right now (the Council of Angels can change this)
  sheltered(a) {              // sleeping among walls you built restores more
    const w = this.world; let c = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const b = w.get(a.x + dx, w.ground(a.x + dx, a.z + dz) + 1, a.z + dz);
      if (b === B.PLANK || b === B.BRICK) c++;
    }
    return c >= 3;
  }

  // ---------- lookups ----------
  alive() { return this.agents.filter(a => a.alive); }
  byId(id) { return this.agents.find(a => a.id === id); }
  byName(n) { const k = String(n || '').trim().toLowerCase(); return k ? this.agents.find(a => a.alive && a.name.toLowerCase() === k) : null; }
  nameOf(id) { const a = this.byId(id); return a ? a.name : 'someone'; }
  ageDays(a) { return a.ageTicks / this.cfg.ticksPerDay; }
  isAdult(a) { return this.ageDays(a) >= this.cfg.adultDays; }
  day() { return Math.floor(this.tick / this.cfg.ticksPerDay) + 1; }
  mem(a, text, imp) { this.memory.add(a, text, imp); }
  uniqueName(raw) {
    let base = (String(raw || '').match(/[A-Za-z][A-Za-z'-]*/) || ['Nameless'])[0].slice(0, 14);
    base = base[0].toUpperCase() + base.slice(1);
    const taken = new Set(this.agents.map(a => a.name.toLowerCase()));
    let n = base, i = 2;
    while (taken.has(n.toLowerCase())) n = `${base}${['', '', 'II', 'III', 'IV', 'V', 'VI'][i] ?? i}`, i++;
    return n;
  }
  setBlock(x, y, z, b) { this.world.set(x, y, z, b); this.emit('block', { x, y, z, b }); }

  // ---------- creation ----------
  freeNear(x, z) {
    const cand = [];
    for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
      if (this.world.walkable(x + dx, z + dz)) cand.push({ x: x + dx, z: z + dz, d: Math.hypot(dx, dz) + this.rng.next() * 0.9 });
    }
    cand.sort((p, q) => p.d - q.d);
    return cand[0] || { x, z };
  }

  makeAgent(o) {
    const day = this.cfg.ticksPerDay;
    const a = {
      id: this.nextId++, name: o.name, sex: o.sex, gen: o.gen, parents: o.parents || [], children: [],
      sheet: o.sheet || null, identity: o.identity, identityHistory: [{ t: this.tick, text: o.identity }],
      color: colorFor(o.name), alive: true, bornTick: this.tick, ageTicks: o.ageTicks || 0,
      lifespan: Math.round((this.cfg.lifespanDays + (o.lifeBonus || 0) + this.rng.next() * 10 - 5) * day),
      x: o.x, z: o.z,
      needs: { hunger: 85, thirst: 85, energy: 90, social: 70, health: 100 },
      inv: { berries: 0, wood: 0, stone: 0 },
      act: null, thinking: false, reflecting: false, lastThink: -99, thinksSinceReflect: 0,
      memories: [], lessons: [], thoughts: [], trust: {}, inbox: [], pending: [],
      speech: null, lastBirth: -1e9, expecting: 0, declaredAt: -1e9, built: 0,
      role: '', roleHistory: [], lastPray: -1e9,
      known: new Uint8Array(this.world.sx * this.world.sz),   // the columns of the island they have actually seen
      journal: [], recalled: [], memSeq: 0,
      professions: [], recipes: [], xp: {}, wear: {}, gmBusy: false,   // trades, what they know how to make, practice, tool wear
    };
    this.agents.push(a);
    this.discover(a);
    return a;
  }

  init() {
    this.world = generateWorld(this.cfg.world);
    const sp = this.world.spawn, day = this.cfg.ticksPerDay;
    const p1 = this.freeNear(sp.x, sp.z);
    const adam = this.makeAgent({
      name: 'Adam', sex: 'male', gen: 0, x: p1.x, z: p1.z, ageTicks: 6 * day, lifeBonus: 5,
      identity: 'The first man. You know nothing but what you perceive. You tend to act first and reflect later. Your character will be shaped by what you choose to do.',
    });
    const p2 = this.freeNear(sp.x + 1, sp.z);
    const eve = this.makeAgent({
      name: 'Eve', sex: 'female', gen: 0, x: p2.x, z: p2.z, ageTicks: 6 * day, lifeBonus: 5,
      identity: 'The first woman. You know nothing but what you perceive. You tend to observe first and plan before you act. Your character will be shaped by what you choose to do.',
    });
    adam.trust.Eve = 3; eve.trust.Adam = 3;
    this.founding.parents = [adam.id, eve.id];
    this.mem(adam, 'You open your eyes in a new world. Eve is beside you.');
    this.mem(eve, 'You open your eyes in a new world. Adam is beside you.');
    this.emit('system', { text: 'Adam and Eve awaken. They will now decide the characters of their first eight children.' });
    this.designFounding(adam, eve);
  }

  // ---------- Adam & Eve design their first children ----------
  designFounding(adam, eve) {
    const n = this.cfg.foundingChildren, per = n / 2, results = {};
    const done = () => {
      if (Object.keys(results).length < 2) return;
      const taken = new Set(['adam', 'eve']);
      const clean = s => ({
        name: str(s.name, 20), sex: /^f/i.test(s.sex) ? 'female' : 'male', temperament: str(s.temperament, 80),
        values: str(s.values, 100), talent: str(s.talent, 100), quirk: str(s.quirk, 100), description: str(s.description, 200),
      });
      const lists = [adam, eve].map(p => (results[p.id] || []).filter(s => s && s.name).map(clean).slice(0, per));
      const merged = [];
      for (let i = 0; i < per; i++) for (const l of lists) if (l[i]) merged.push(l[i]);
      let fb = 0, usedFallback = 0;
      // Anything the two could not agree on distinctly is filled from a curated set of very different characters.
      for (const f of FALLBACK_SHEETS) {
        if (merged.length >= n) break;
        if (!merged.some(m => this.alike(m, f))) { merged.push({ ...f }); usedFallback++; }
      }
      while (merged.length < n) { merged.push({ ...FALLBACK_SHEETS[fb++ % FALLBACK_SHEETS.length] }); usedFallback++; }
      const sheets = merged.slice(0, n).map(s => {
        let name = (String(s.name).match(/[A-Za-z][A-Za-z'-]*/) || ['Child'])[0];
        name = name[0].toUpperCase() + name.slice(1);
        let u = name, i = 2; while (taken.has(u.toLowerCase())) u = name + i++;
        taken.add(u.toLowerCase()); return { ...s, name: u };
      });
      this.founding.sheets = sheets; this.founding.ready = true;
      this.founding.nextTick = this.tick + Math.round(1.5 * this.cfg.ticksPerDay);
      this.emit('founding', { sheets, usedFallback });
    };
    // Adam decides first; Eve then sees his choices and designs children that differ from them.
    // Two characters are "alike" when their temperament/values share most of their words.
    const words = s => new Set(`${s.temperament} ${s.values}`.toLowerCase().match(/[a-z]{4,}/g) || []);
    const alike = (s, t) => {
      const a = words(s), b = words(t); if (!a.size || !b.size) return false;
      let k = 0; for (const w of a) if (b.has(w)) k++;
      return k / Math.min(a.size, b.size) >= 0.4;
    };
    const distinct = (list, against) => {
      const kept = [];
      for (const s of list) if (![...against, ...kept].some(t => alike(s, t))) kept.push(s);
      return kept.slice(0, per);
    };
    this.alike = alike;
    // check(list) returns the accepted list, or null to ask once more with a firmer note.
    const ask = (p, q, existing, next, check, retried = false) => this.llm.enqueue({
      prio: 0, tier: 'wise', maxTokens: 900,
      messages: foundingPrompt(p, q, per, existing, retried),
      onDone: (text, err) => {
        const j = parseJSON(text);
        if (err || !j) this.emit('llm_error', { where: `${p.name} designing children`, error: String(err?.message || 'unparseable reply') });
        let list = Array.isArray(j?.children) ? j.children.filter(s => s && s.name) : [];
        const checked = check ? check(list) : list;
        if (checked === null && !retried) return ask(p, q, existing, next, check, true);
        results[p.id] = checked === null ? distinct(list, existing) : checked;
        next ? next(results[p.id]) : done();
      },
    });
    ask(adam, eve, [], mine => {
      mine = distinct(mine, []);
      results[adam.id] = mine;
      ask(eve, adam, mine, null, hers => {
        hers = distinct(hers, mine);
        if (hers.length >= per) return hers;
        this.emit('system', { text: `Eve's first draft was too similar to Adam's children (${hers.length}/${per} distinct). She tries again.` });
        return null; // ask again once with a firmer note
      });
    });
  }

  processFounding() {
    const f = this.founding;
    if (!f.ready || !f.sheets.length || this.tick < f.nextTick) return;
    const adam = this.byId(f.parents[0]), eve = this.byId(f.parents[1]);
    if (!eve || !eve.alive) { f.sheets = []; this.emit('system', { text: 'Eve is gone; the remaining founding children will never be born.' }); return; }
    if (eve.needs.hunger < 20 || eve.needs.thirst < 20 || this.alive().length >= this.cfg.popCap) { f.nextTick = this.tick + 30; return; }
    this.spawnChild(f.sheets.shift(), eve, adam);
    f.nextTick = this.tick + Math.round(1.2 * this.cfg.ticksPerDay);
  }

  spawnChild(sheet, mother, father) {
    const pos = this.freeNear(mother.x, mother.z);
    const gen = Math.max(mother.gen, father ? father.gen : 0) + 1;
    const kid = this.makeAgent({
      name: this.uniqueName(sheet.name), sex: /^f/i.test(sheet.sex) ? 'female' : 'male', gen,
      parents: [mother.id, father ? father.id : mother.id], sheet, identity: identityText(sheet), x: pos.x, z: pos.z,
    });
    kid.known.set(mother.known);                      // a child grows up knowing the places its mother knew
    for (const p of [mother, father]) if (p) {
      p.children.push(kid.id); p.lastBirth = this.tick; p.expecting = 0;
      kid.trust[p.name] = 4; p.trust[kid.name] = 4;
      for (const l of p.lessons.slice(-2)) kid.lessons.push(`(${p.name} taught you) ${l}`);
      this.mem(p, `${kid.name} was born, your ${kid.sex === 'female' ? 'daughter' : 'son'}.`);
    }
    this.mem(kid, `You were born to ${mother.name}${father ? ' and ' + father.name : ''}.`);
    this.stats.births++;
    this.emit('birth', { id: kid.id, name: kid.name, sex: kid.sex, gen, parents: kid.parents.map(id => this.nameOf(id)), identity: kid.identity });
    return kid;
  }

  processPregnancies() {
    const due = this.pregnancies.filter(p => p.due <= this.tick);
    if (!due.length) return;
    this.pregnancies = this.pregnancies.filter(p => p.due > this.tick);
    for (const p of due) {
      const mother = this.byId(p.mother), father = this.byId(p.father);
      if (!mother || !mother.alive) continue;
      if (this.alive().length >= this.cfg.popCap) { this.mem(mother, 'The land cannot feed another mouth right now.'); mother.expecting = 0; continue; }
      const taken = this.agents.map(a => a.name);
      this.llm.enqueue({
        prio: 0, tier: 'wise', maxTokens: 400, messages: childPrompt(this, mother, father || mother, taken),
        onDone: (text, err) => {
          let s = parseJSON(text);
          if (err || !s || !s.name) {
            this.emit('llm_error', { where: 'designing a newborn', error: String(err?.message || 'unparseable reply') });
            s = { ...this.rng.pick(FALLBACK_SHEETS), sex: this.rng.chance(0.5) ? 'male' : 'female' };
          }
          this.spawnChild({
            name: str(s.name, 20), sex: s.sex, temperament: str(s.temperament, 80), values: str(s.values, 100),
            talent: str(s.talent, 100), quirk: str(s.quirk, 100), description: str(s.description, 200),
          }, mother, father);
        },
      });
    }
  }

  // ---------- the tick ----------
  step() {
    this.tick++;
    this.council.step();
    if (this.tick % 10 === 0) this.upkeepWorld();
    for (const a of this.alive()) this.stepAgent(a);
    this.processPregnancies();
    this.processFounding();
    if (this.tick % 20 === 0) this.sample();
  }

  upkeepWorld() {
    for (const n of this.world.nodes) {
      if (n.type !== 'berries' && n.type !== 'tree') {      // resources revealed through the Game Master
        if (n.amount < n.max && this.tick >= n.readyAt) { n.amount++; n.readyAt = this.tick + Math.round(n.regrow / this.regrowMult()); }
        continue;
      }
      if (n.type !== 'berries' || n.amount >= 3 || this.tick < n.readyAt) continue;
      n.amount++; n.readyAt = this.tick + Math.round(130 / this.regrowMult());
      const g = this.world.ground(n.x, n.z);
      if (this.world.get(n.x, g + 1, n.z) === B.BUSH_EMPTY) this.setBlock(n.x, g + 1, n.z, B.BUSH);
    }
  }

  sample() {
    const al = this.alive();
    this.popHistory.push({ tick: this.tick, pop: al.length, births: this.stats.births, deaths: this.stats.deaths, maxGen: al.reduce((m, a) => Math.max(m, a.gen), 0) });
    if (this.popHistory.length > 800) this.popHistory.shift();
  }

  stepAgent(a) {
    const n = a.needs, kid = this.isAdult(a) ? 1 : 0.8, asleep = a.act && a.act.type === 'sleep';
    a.ageTicks++;
    const cm = this.council.m;     // changes decreed by the Council of Angels
    n.hunger = clamp(n.hunger - 0.18 * kid * (asleep ? 0.5 : 1) * cm.hunger, 0, 100);
    n.thirst = clamp(n.thirst - 0.25 * kid * (asleep ? 0.5 : 1) * cm.thirst, 0, 100);
    if (!asleep) n.energy = clamp(n.energy - 0.1 * cm.energy, 0, 100);
    n.social = clamp(n.social - 0.05, 0, 100);
    if (n.hunger <= 0 || n.thirst <= 0 || n.energy <= 0) n.health = clamp(n.health - 0.4, 0, 100);
    else if (n.hunger > 30 && n.thirst > 30) n.health = clamp(n.health + 0.1 * cm.health_regen, 0, 100);
    if (n.health <= 0) return this.die(a, n.thirst <= 0 ? 'thirst' : n.hunger <= 0 ? 'starvation' : 'exhaustion');
    const ripe = a.lifespan * 0.8;
    if (a.ageTicks >= a.lifespan || (a.ageTicks > ripe && this.rng.next() < ((a.ageTicks - ripe) / (a.lifespan - ripe)) * 0.006)) return this.die(a, 'old age');

    if (a.act) this.runAct(a);
    if (!a.act) this.maybeThink(a);
    if (a.speech && a.speech.until < this.tick) a.speech = null;
  }

  die(a, cause) {
    a.alive = false; a.act = null; a.deathTick = this.tick; a.cause = cause;
    this.stats.deaths++;
    this.pregnancies = this.pregnancies.filter(p => p.mother !== a.id);
    const family = new Set([...a.parents, ...a.children]);
    for (const o of this.alive()) if (family.has(o.id) || dist(o, a) <= 14) {
      this.mem(o, `${a.name} died (${cause}) at age ${this.ageDays(a).toFixed(0)} days.`);
      o.needs.social = clamp(o.needs.social - (family.has(o.id) ? 25 : 8), 0, 100);
    }
    this.emit('death', { id: a.id, name: a.name, cause, age: +this.ageDays(a).toFixed(1), gen: a.gen });
    this.council.onDeath(a, cause);     // an adult who dies may choose to become an Angel
  }

  // ---------- thinking ----------
  maybeThink(a) {
    if (a.thinking || this.tick - a.lastThink < 3 || this.llm.queue.length > this.cfg.popCap) return;
    a.thinking = true; a.lastThink = this.tick;
    this.llm.enqueue({
      prio: 1, valid: () => a.alive,
      messages: [{ role: 'system', content: systemPrompt(this, a) }, { role: 'user', content: thinkPrompt(this, a) }],
      onDone: (text, err) => this.onThought(a, text, err),
    });
  }

  onThought(a, text, err) {
    a.thinking = false;
    if (!a.alive) return;
    const dazed = why => { a.act = { type: 'wait', until: this.tick + 15, label: why }; };
    if (err || !text) { this.emit('llm_error', { where: `${a.name} thinking`, error: String(err?.message || 'empty') }); return dazed('dazed'); }
    const j = parseJSON(text);
    if (!j || !j.action || typeof j.action !== 'object') { this.emit('garbled', { name: a.name, raw: str(text, 160) }); return dazed('confused'); }
    const thought = str(j.thought, 200);
    a.thoughts.push({ t: this.tick, text: thought, action: j.action });
    if (a.thoughts.length > 30) a.thoughts.shift();
    this.emit('thought', { id: a.id, name: a.name, text: thought, action: str(JSON.stringify(j.action), 160) });
    if (++a.thinksSinceReflect >= 7 && !a.reflecting) this.reflect(a);
    this.startAction(a, j.action);
  }

  reflect(a) {
    a.reflecting = true; a.thinksSinceReflect = 0;
    this.llm.enqueue({
      prio: 2, maxTokens: 320, valid: () => a.alive, messages: reflectPrompt(this, a),
      onDone: (text, err) => {
        a.reflecting = false;
        const j = parseJSON(text);
        if (err || !j || !a.alive) return;
        for (const l of (Array.isArray(j.lessons) ? j.lessons : []).slice(0, 2)) {
          const s = str(l, 160);
          if (s && !a.lessons.includes(s)) { a.lessons.push(s); this.emit('lesson', { id: a.id, name: a.name, text: s }); }
        }
        if (a.lessons.length > 14) a.lessons.splice(0, a.lessons.length - 14);
        if (j.trust && typeof j.trust === 'object') {
          for (const [k, v] of Object.entries(j.trust)) {
            const o = this.byName(k); if (!o || o.id === a.id || typeof v !== 'number') continue;
            a.trust[o.name] = clamp(Math.round((a.trust[o.name] || 0) + clamp(v, -3, 3)), -10, 10);
          }
        }
        const id = str(j.identity, 320);
        const lastRewrite = a.identityHistory[a.identityHistory.length - 1].t;
        if (id.length > 20 && id !== a.identity && this.tick - lastRewrite >= this.cfg.ticksPerDay * 1.5) {
          a.identity = id; a.identityHistory.push({ t: this.tick, text: id });
          this.emit('identity', { id: a.id, name: a.name, text: id });
        }
      },
    });
  }

  // ---------- actions ----------
  fail(a, msg) {
    this.mem(a, `(Failed) ${msg}`);
    a.act = { type: 'wait', until: this.tick + 4, label: 'pausing' };
  }
  setAct(a, type, ticks, label, extra = {}) { a.act = { type, until: this.tick + ticks, label, ...extra }; }
  interrupt(o, strong) {
    if (!o.act) return;
    if (['sleep', 'wait'].includes(o.act.type) || (strong && ['move', 'other'].includes(o.act.type))) o.act = null;
  }

  startAction(a, act) {
    const w = this.world, type = str(act.type, 20).toLowerCase();
    switch (type) {
      case 'move': return this.startMove(a, str(act.to, 60));
      case 'gather': {
        let what = str(act.what, 20).toLowerCase();
        if (what === 'tree' || what === 'logs') what = 'wood';
        if (what === 'berry' || what === 'food') what = 'berries';
        what = what.replace(/ /g, '_');
        if (!['berries', 'wood', 'stone'].includes(what) && !this.gm.nodeTypes[what]) return this.fail(a, `You cannot gather "${what}".`);
        if (!this.gatherTarget(a, what)) return this.fail(a, `There is no ${what} within reach; you must stand next to it (use move first).`);
        return this.setAct(a, 'gather', 8, `gathering ${what}`, { what });
      }
      case 'drink': {
        if (!this.nearWater(a)) return this.fail(a, 'No water within reach; stand at the shore first.');
        return this.setAct(a, 'drink', 4, 'drinking');
      }
      case 'eat': {
        let item = str(act.item, 40).toLowerCase() || 'berries';
        if (item === 'berry') item = 'berries';
        if (!(a.inv[item] > 0)) return this.fail(a, `You have no ${item} to eat.`);
        if (!this.gm.itemDef(item) || !Object.keys(this.gm.itemDef(item).props).some(k => ['nutrition', 'hydration', 'energy', 'heal'].includes(k))) return this.fail(a, `${item} is not something you can eat or drink.`);
        return this.setAct(a, 'eat', 3, 'eating', { item });
      }
      case 'do': return this.gm.attempt(a, act.what ?? act.text);
      case 'request_profession': return this.gm.requestProfession(a, act);
      case 'teach': return this.gm.teach(a, act);
      case 'consult': return this.net.start(a, act);
      case 'sleep': return this.setAct(a, 'sleep', 140, 'sleeping');
      case 'wait': return this.setAct(a, 'wait', 12, 'waiting');
      case 'other': {
        const text = str(act.text, 160);
        this.mem(a, `You: ${text}`);
        this.emit('other', { id: a.id, name: a.name, text });
        return this.setAct(a, 'other', 8, 'doing something');
      }
      case 'say': return this.startSay(a, act);
      case 'give': return this.startGive(a, act);
      case 'build': return this.startBuild(a, act);
      case 'propose': return this.startPropose(a, act);
      case 'accept': return this.startAccept(a, act);
      case 'declare': return this.startDeclare(a, act);
      case 'endorse': case 'oppose': return this.startVote(a, act, type === 'endorse');
      case 'pray': return this.startPray(a, act);
      case 'adopt_role': return this.startRole(a, act);
      case 'explore': return this.startExplore(a, act);
      case 'share_map': return this.startShareMap(a, act);
      case 'recall': return this.startRecall(a, act);
      case 'note': return this.startNote(a, act);
      default: return this.fail(a, `You hesitate; "${type || '?'}" is not something you can do.`);
    }
  }

  makeGoal(spec) {
    const w = this.world;
    return (x, z) => Math.max(Math.abs(x - spec.tx), Math.abs(z - spec.tz)) <= spec.r && w.walkable(x, z);
  }

  startMove(a, to) {
    const w = this.world, low = to.toLowerCase();
    let spec = null, label = to;
    const kind = { water: 'water', berries: 'berries', berry: 'berries', bush: 'berries', tree: 'tree', wood: 'tree', stone: 'stone' }[low];
    // Only places the person has actually seen (or been told about) can be walked to by name.
    if (kind === 'water') { const t = w.nearestColumn(B.WATER, a.x, a.z, a.known); if (t) spec = { tx: t.x, tz: t.z, r: 1 }; }
    else if (kind === 'berries' || kind === 'tree') { const t = w.nearestNode(kind, a.x, a.z, this.tick, a.known); if (t) spec = { tx: t.x, tz: t.z, r: 1 }; }
    else if (kind === 'stone') { const t = w.nearestColumn(B.STONE, a.x, a.z, a.known); if (t) spec = { tx: t.x, tz: t.z, r: 1 }; }
    else {
      const person = this.byName(low);
      const m = low.match(/(-?\d+)\s*[, ]\s*(-?\d+)/);
      if (person && person.id !== a.id) { spec = { tx: person.x, tz: person.z, r: 2, follow: person.id }; label = person.name; }
      else if (m) { const tx = +m[1], tz = +m[2]; spec = { tx, tz, r: w.walkable(tx, tz) ? 0 : 1 }; label = `(${tx},${tz})`; }
      else return this.fail(a, `You do not know where "${to}" is.`);
    }
    if (!spec) return this.fail(a, `You have not found any ${low} yet. Use explore to discover more of the island, or ask someone who knows.`);
    const path = w.findPath(a.x, a.z, this.makeGoal(spec));
    if (!path) return this.fail(a, `You cannot find a way to reach ${label}.`);
    if (!path.length) { this.mem(a, `You are already at ${label}.`); return this.setAct(a, 'wait', 3, 'arrived'); }
    a.act = { type: 'move', label: `walking to ${label}`, path, spec, until: this.tick + path.length * 2 + 30 };
  }

  gatherTarget(a, what) {
    const w = this.world;
    if (what === 'berries') return w.nodes.find(n => n.type === 'berries' && n.amount > 0 && cheb(n, a) <= 1) || null;
    if (what === 'wood') return w.nodes.find(n => n.type === 'tree' && n.readyAt <= this.tick && cheb(n, a) <= 1) || null;
    if (what !== 'stone') return w.nodes.find(n => n.type === what && n.amount > 0 && cheb(n, a) <= 1) || null;   // resources revealed by the Game Master
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if ((dx || dz) && w.groundBlock(a.x + dx, a.z + dz) === B.STONE) return { x: a.x + dx, z: a.z + dz };
    }
    return null;
  }
  nearWater(a) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (this.world.groundBlock(a.x + dx, a.z + dz) === B.WATER) return true;
    return false;
  }

  startSay(a, act) {
    const text = str(act.text, 200), toRaw = str(act.to, 40);
    if (!text) return this.fail(a, 'You had nothing to say.');
    let targets, direct = null;
    if (toRaw && !isAll(toRaw)) {
      direct = this.byName(toRaw);
      if (!direct || direct.id === a.id) return this.fail(a, `There is no one called "${toRaw}" to talk to.`);
      if (dist(a, direct) > 8) return this.fail(a, `${direct.name} is too far away to hear you.`);
      targets = [direct];
    } else targets = this.alive().filter(o => o.id !== a.id && dist(a, o) <= 8);
    this.mem(a, `You said${direct ? ' to ' + direct.name : ''}: "${text}"`);
    for (const o of targets) {
      o.inbox.push({ from: a.name, text, private: !!direct });
      if (o.inbox.length > 6) o.inbox.shift();
      this.mem(o, `${a.name} said${direct ? ' to you' : ''}: "${text}"`);
      o.needs.social = clamp(o.needs.social + 8, 0, 100);
      this.interrupt(o, !!direct);
    }
    if (targets.length) a.needs.social = clamp(a.needs.social + 8, 0, 100);
    a.speech = { text, until: this.tick + 14 };
    this.emit('say', { id: a.id, from: a.name, to: direct ? direct.name : 'all', heard: targets.length, text });
    this.setAct(a, 'say', 3, 'talking');
  }

  startGive(a, act) {
    const t = this.byName(act.to), item = str(act.item, 40).toLowerCase().replace(/^berry$/, 'berries').replace(/^logs?$/, 'wood');
    const qty = clamp(Math.floor(+act.qty || 1), 1, 20);
    if (!t || t.id === a.id) return this.fail(a, `There is no one called "${str(act.to, 30)}" to give to.`);
    if (!(a.inv[item] > 0)) return this.fail(a, `You do not have any ${item || 'such thing'} to give.`);
    if (dist(a, t) > 4) return this.fail(a, `${t.name} is too far away to hand things to.`);
    if (a.inv[item] < qty) return this.fail(a, `You only have ${a.inv[item]} ${item}.`);
    a.inv[item] -= qty; t.inv[item] = (t.inv[item] || 0) + qty;
    t.trust[a.name] = clamp((t.trust[a.name] || 0) + 2, -10, 10);
    this.mem(a, `You gave ${qty} ${item} to ${t.name}.`);
    this.mem(t, `${a.name} gave you ${qty} ${item}.`);
    this.emit('give', { from: a.name, to: t.name, item, qty });
    this.interrupt(t, false);
    this.setAct(a, 'give', 3, 'giving');
  }

  startBuild(a, act) {
    const w = this.world, blk = str(act.block, 40).toLowerCase();
    const m = String(act.at ?? '').match(/(-?\d+)\s*[, ]\s*(-?\d+)/);
    const made = this.gm.items[blk];
    if (!['wood', 'stone'].includes(blk) && !(made && made.props.block)) return this.fail(a, 'You can build with wood, stone, or a structure piece you have made.');
    if (!(a.inv[blk] >= 1)) return this.fail(a, `You have no ${blk} to build with.`);
    if (!m) return this.fail(a, 'You must say where to build, as "x,z".');
    const tx = +m[1], tz = +m[2];
    if (!w.inb(tx, tz) || cheb({ x: tx, z: tz }, a) > 3) return this.fail(a, 'That spot is too far away; you can build within 3 tiles of you.');
    if (tx === a.x && tz === a.z) return this.fail(a, 'You cannot build on the spot where you stand.');
    const g = w.ground(tx, tz);
    if (g < 0 || g + 2 >= w.sy || w.groundBlock(tx, tz) === B.WATER || w.get(tx, g + 1, tz) !== 0) return this.fail(a, 'You cannot build there.');
    this.setAct(a, 'build', 8, `building with ${blk}`, { blk, tx, tz });
  }

  startPropose(a, act) {
    const t = this.byName(act.to), cd = this.cfg.birthCooldownDays * this.cfg.ticksPerDay;
    if (!t || t.id === a.id) return this.fail(a, `There is no one called "${str(act.to, 30)}".`);
    const why = this.cannotConceive(a, t);
    if (why) return this.fail(a, why);
    if (this.tick - a.lastBirth < cd) return this.fail(a, 'You are not ready for another child yet.');
    t.pending = t.pending.filter(p => p.from !== a.id);
    t.pending.push({ from: a.id, name: a.name, expires: this.tick + 120 });
    this.mem(a, `You asked ${t.name} to have a child with you.`);
    this.mem(t, `${a.name} asks you to have a child together. You may accept or ignore.`);
    this.emit('propose', { from: a.name, to: t.name });
    this.interrupt(t, true);
    this.setAct(a, 'propose', 3, 'asking');
  }

  cannotConceive(a, t) {
    if (!this.isAdult(a) || !this.isAdult(t)) return 'Only adults can have children.';
    if (a.sex === t.sex) return 'A child needs a mother and a father.';
    if (dist(a, t) > 6) return `${t.name} is too far away.`;
    if (a.expecting || t.expecting) return 'A child is already on the way.';
    if (this.alive().length >= this.cfg.popCap) return 'The land cannot yet feed another person.';
    if (a.needs.hunger < 25 || t.needs.hunger < 25 || a.needs.thirst < 25 || t.needs.thirst < 25) return 'You are too weak to start a family right now.';
    return null;
  }

  startAccept(a, act) {
    const from = str(act.from ?? act.to, 30).toLowerCase();
    const p = a.pending.find(q => q.expires > this.tick && q.name.toLowerCase() === from);
    const o = p && this.byId(p.from);
    if (!p || !o || !o.alive) return this.fail(a, 'Nobody has a standing request from that person.');
    const why = this.cannotConceive(a, o);
    if (why) return this.fail(a, why);
    a.pending = a.pending.filter(q => q !== p);
    const mother = a.sex === 'female' ? a : o, father = a.sex === 'female' ? o : a;
    const due = this.tick + Math.round(this.cfg.gestationDays * this.cfg.ticksPerDay);
    this.pregnancies.push({ mother: mother.id, father: father.id, due });
    mother.expecting = due; father.expecting = due; mother.lastBirth = father.lastBirth = this.tick;
    a.trust[o.name] = clamp((a.trust[o.name] || 0) + 1, -10, 10);
    o.trust[a.name] = clamp((o.trust[a.name] || 0) + 1, -10, 10);
    this.mem(a, `You and ${o.name} will have a child.`); this.mem(o, `${a.name} agreed; you will have a child together.`);
    this.emit('pregnant', { mother: mother.name, father: father.name });
    this.interrupt(o, true);
    this.setAct(a, 'accept', 3, 'agreeing');
  }

  startDeclare(a, act) {
    const kind = ['law', 'role', 'norm', 'place', 'agreement'].includes(str(act.kind, 12).toLowerCase()) ? str(act.kind, 12).toLowerCase() : 'norm';
    const text = str(act.text, 180);
    if (text.length < 4) return this.fail(a, 'You had nothing to declare.');
    if (this.tick - a.declaredAt < this.cfg.ticksPerDay * 0.5) return this.fail(a, 'You declared something very recently; give people time.');
    a.declaredAt = this.tick;
    const e = { id: this.nextLedgerId++, tick: this.tick, by: a.id, byName: a.name, kind, text, for: [a.id], against: [], status: 'active' };
    this.ledger.push(e);
    this.mem(a, `You declared a ${kind} (#${e.id}): "${text}"`);
    for (const o of this.alive()) if (o.id !== a.id && dist(o, a) <= 12) {
      o.inbox.push({ from: a.name, text: `[declares a ${kind} #${e.id}] ${text}`, private: false });
      this.mem(o, `${a.name} declared a ${kind} (#${e.id}): "${text}"`);
      this.interrupt(o, false);
    }
    this.emit('declare', { id: e.id, by: a.name, kind, text });
    this.emit('ledger', { ledger: this.ledger.slice(-80) });
    this.setAct(a, 'declare', 4, 'declaring');
  }

  startVote(a, act, support) {
    const e = this.ledger.find(l => l.id === Math.floor(+act.id));
    if (!e || e.status !== 'active') return this.fail(a, 'No such active declaration.');
    e.for = e.for.filter(i => i !== a.id); e.against = e.against.filter(i => i !== a.id);
    (support ? e.for : e.against).push(a.id);
    if (e.against.length >= 2 && e.against.length >= e.for.length + 2) e.status = 'repealed';
    this.mem(a, `You ${support ? 'endorsed' : 'opposed'} #${e.id} ("${e.text}").`);
    this.emit('vote', { by: a.name, id: e.id, support, status: e.status });
    this.emit('ledger', { ledger: this.ledger.slice(-80) });
    this.setAct(a, 'vote', 3, support ? 'endorsing' : 'opposing');
  }

  // ---------- progressive discovery: you only know the island as far as you have walked ----------
  discover(a) {
    const w = this.world, R = 7, k = a.known;
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dz * dz > R * R) continue;
      const x = a.x + dx, z = a.z + dz;
      if (w.inb(x, z)) k[z * w.sx + x] = 1;
    }
  }
  exploredPct(a) { let n = 0; for (const v of a.known) n += v; return Math.round((100 * n) / a.known.length); }

  startExplore(a, act) {
    const w = this.world, dir = str(act.direction, 12).toLowerCase();
    const V = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0], northeast: [1, -1], northwest: [-1, -1], southeast: [1, 1], southwest: [-1, 1] };
    const vec = V[dir] || null;
    const unknownNear = (x, z) => {
      let u = 0;
      for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) { const X = x + dx, Z = z + dz; if (w.inb(X, Z) && !a.known[Z * w.sx + X]) u++; }
      return u;
    };
    const goal = (x, z) => (!vec || (x - a.x) * vec[0] + (z - a.z) * vec[1] > 2) && unknownNear(x, z) >= 14;
    const path = w.findPath(a.x, a.z, goal, 120);
    if (!path || !path.length) return this.fail(a, `You find nothing new to discover${vec ? ' to the ' + dir : ''}.`);
    const last = path[path.length - 1];
    a.act = { type: 'move', label: `exploring${vec ? ' ' + dir : ''}`, path, spec: { tx: last[0], tz: last[1], r: 0 }, until: this.tick + path.length * 2 + 30 };
  }

  startShareMap(a, act) {
    const t = this.byName(act.to);
    if (!t || t.id === a.id) return this.fail(a, `There is no one called "${str(act.to, 30)}" to share your knowledge of the land with.`);
    if (dist(a, t) > 4) return this.fail(a, `${t.name} is too far away to show things to.`);
    const before = this.exploredPct(t);
    for (let i = 0; i < a.known.length; i++) { const v = a.known[i] | t.known[i]; a.known[i] = v; t.known[i] = v; }
    this.mem(a, `You and ${t.name} compared what you each know of the land.`, 5);
    this.mem(t, `${a.name} shared what they know of the land; you now know ${this.exploredPct(t)}% of it (was ${before}%).`, 5);
    this.interrupt(t, false);
    this.emit('share_map', { from: a.name, to: t.name });
    this.setAct(a, 'share_map', 4, 'sharing what they know');
  }

  startRecall(a, act) {
    const cue = str(act.cue ?? act.about ?? act.text, 80);
    if (!cue) return this.fail(a, 'You tried to remember, but about what?');
    const hits = this.memory.recall(a, words(cue), 6, null, true);
    a.recalled = hits.length ? hits.map(m => `(${this.memory.when(m)}) ${m.text}`) : [`You search your memory for "${cue}" but find nothing clear.`];
    this.setAct(a, 'recall', 2, 'remembering');
  }

  startNote(a, act) {
    const text = str(act.text, 200);
    if (!text) return this.fail(a, 'You had nothing to write down.');
    a.journal.push({ t: this.tick, text }); if (a.journal.length > 40) a.journal.shift();
    this.mem(a, `You wrote a note to yourself: "${text}"`, 6);
    this.setAct(a, 'note', 3, 'writing a note');
  }

  // ---------- roles: any title an individual invents for themselves ----------
  startRole(a, act) {
    const role = str(act.role, 40);
    if (role.length < 2) return this.fail(a, 'You did not say what role you take.');
    if (role === a.role) return this.fail(a, 'That is already your role.');
    a.role = role; a.roleHistory.push({ t: this.tick, role });
    this.mem(a, `You took on a role of your own choosing: "${role}".`);
    for (const o of this.alive()) if (o.id !== a.id && dist(o, a) <= 12) this.mem(o, `${a.name} now calls themself "${role}".`);
    this.emit('role', { id: a.id, name: a.name, role });
    this.setAct(a, 'adopt', 3, 'choosing a role');
  }

  // ---------- the Voice in the sky: the human's channel to the society ----------
  startPray(a, act) {
    const text = str(act.text, 300);
    if (text.length < 2) return this.fail(a, 'You had no words for the sky.');
    if (this.tick - a.lastPray < this.cfg.ticksPerDay * 0.25) return this.fail(a, 'You called to the sky only moments ago.');
    if (this.prayers.filter(p => p.by === a.id && p.status === 'open').length >= 2) return this.fail(a, 'Your earlier calls to the sky are still unanswered.');
    a.lastPray = this.tick;
    const p = { id: this.nextPrayerId++, tick: this.tick, by: a.id, byName: a.name, text, status: 'open', reply: null };
    this.prayers.push(p);
    this.mem(a, `You called out to the sky: "${text}"`);
    this.emit('prayer', { id: p.id, by: a.name, text });
    this.emitPrayers();
    this.setAct(a, 'pray', 4, 'calling to the sky');
  }
  emitPrayers() { this.emit('prayers', { prayers: this.prayers.slice(-60) }); }
  skyStats(a) {
    const mine = this.prayers.filter(p => p.by === a.id);
    return { calls: mine.length, answered: mine.filter(p => p.status === 'answered').length };
  }

  // The human speaks. to = 'all' or an agent id; replyTo = prayer id when answering one.
  godSpeak({ to, text, replyTo }) {
    text = str(text, 500);
    if (!text) return;
    const prayer = replyTo != null ? this.prayers.find(p => p.id === +replyTo) : null;
    let targets;
    if (prayer) targets = [this.byId(prayer.by)].filter(a => a && a.alive);
    else if (to === 'all') targets = this.alive();
    else targets = [this.byId(+to)].filter(a => a && a.alive);
    if (!targets.length) return;
    const direct = !!prayer || to !== 'all';
    for (const o of targets) {
      o.inbox.push({ from: 'a Voice from the sky', text, private: direct });
      if (o.inbox.length > 6) o.inbox.shift();
      this.mem(o, `A Voice from the sky ${prayer ? 'answered your call' : direct ? 'spoke to you' : 'spoke to everyone'}: "${text}"`);
      o.needs.social = clamp(o.needs.social + 10, 0, 100);
      if (o.act && o.act.type !== 'gather' && o.act.type !== 'build') o.act = null;   // it gets their full attention
    }
    if (prayer) { prayer.status = 'answered'; prayer.reply = text; prayer.replyTick = this.tick; }
    this.emit('god_say', { to: direct ? targets[0].name : 'everyone', text, replyTo: prayer ? prayer.id : null });
    this.emitPrayers();
  }
  // Ignoring is silent: the person is never told. They only experience the absence of an answer.
  godIgnore(id) {
    const p = this.prayers.find(q => q.id === +id);
    if (!p || p.status !== 'open') return;
    p.status = 'ignored';
    this.emit('god_ignore', { id: p.id, by: p.byName });
    this.emitPrayers();
  }

  ledgerSummary() {
    return this.ledger.filter(e => e.status === 'active')
      .sort((p, q) => (q.for.length - q.against.length) - (p.for.length - p.against.length) || q.id - p.id)
      .slice(0, 6)
      .map(e => `#${e.id} ${e.kind} by ${e.byName}: "${e.text}" (${e.for.length} for, ${e.against.length} against)`);
  }

  // ---------- running the current action ----------
  runAct(a) {
    const act = a.act, n = a.needs, w = this.world;
    if (act.type === 'move') {
      if (act.spec.follow && this.tick % 6 === 0) {
        const f = this.byId(act.spec.follow);
        if (f && f.alive) { act.spec.tx = f.x; act.spec.tz = f.z; act.path = w.findPath(a.x, a.z, this.makeGoal(act.spec)) || []; }
      }
      if (!act.path.length || this.tick > act.until) { a.act = null; return; }
      if ((this.tick + a.id) % 2) return;
      const [nx, nz] = act.path[0];
      if (!w.canStep(a.x, a.z, nx, nz)) {
        act.path = w.findPath(a.x, a.z, this.makeGoal(act.spec));
        if (!act.path) { this.fail(a, 'Your way was blocked.'); }
        return;
      }
      act.path.shift(); a.x = nx; a.z = nz; this.discover(a);
      if (!act.path.length) a.act = null;
      return;
    }
    if (act.type === 'sleep') {
      const snug = this.sheltered(a);
      n.energy = clamp(n.energy + (snug ? 1.2 : 0.8), 0, 100);
      if (snug) n.health = clamp(n.health + 0.15, 0, 100);
      if (n.energy >= 98 || this.tick >= act.until) { this.mem(a, 'You woke up rested.'); a.act = null; }
      else if (n.hunger < 12 || n.thirst < 12) { this.mem(a, 'Hunger or thirst woke you.'); a.act = null; }
      return;
    }
    if (this.tick >= act.until) this.finishAct(a);
  }

  finishAct(a) {
    const act = a.act, w = this.world;
    a.act = null;
    switch (act.type) {
      case 'gather': {
        const t = this.gatherTarget(a, act.what);
        if (!t) return this.mem(a, `The ${act.what} was gone before you could take it.`);
        const { mult, tool } = this.gm.toolMult(a, act.what);   // a tool you carry makes the harvest bigger
        if (act.what === 'berries') {
          const take = Math.min(t.amount, 1 + this.rng.int(2)), got = Math.round(take * mult);
          t.amount -= take; t.readyAt = this.tick + Math.round(130 / this.regrowMult()); a.inv.berries += got;
          if (t.amount <= 0) { const g = w.ground(t.x, t.z); if (w.get(t.x, g + 1, t.z) === B.BUSH) this.setBlock(t.x, g + 1, t.z, B.BUSH_EMPTY); }
          this.mem(a, `You picked ${got} berries.`);
        } else if (act.what === 'wood') {
          const got = Math.round(2 * mult);
          t.readyAt = this.tick + Math.round(360 / this.regrowMult()); a.inv.wood += got; this.mem(a, `You chopped ${got} wood.`);
        } else if (act.what === 'stone') {
          const g = w.ground(t.x, t.z), got = Math.round(mult); this.setBlock(t.x, g, t.z, B.AIR); a.inv.stone += got; this.mem(a, `You mined ${got} stone.`);
        } else {
          const take = Math.min(t.amount, 1 + this.rng.int(2)), got = Math.round(take * mult);
          t.amount -= take; t.readyAt = this.tick + t.regrow; a.inv[t.item] = (a.inv[t.item] || 0) + got;
          this.mem(a, `You gathered ${got} ${t.item}.`);
        }
        if (tool) this.gm.wear(a, tool);
        return;
      }
      case 'drink': a.needs.thirst = clamp(a.needs.thirst + 45, 0, 100); return this.mem(a, 'You drank water.');
      case 'eat': this.gm.eat(a, act.item); return;
      case 'craft': return this.gm.finishCraft(a, act);
      case 'build': {
        if (!(a.inv[act.blk] >= 1)) return;
        const g = w.ground(act.tx, act.tz);
        if (g < 0 || w.get(act.tx, g + 1, act.tz) !== 0) return this.mem(a, 'The spot was no longer free.');
        a.inv[act.blk]--; a.built++;
        this.setBlock(act.tx, g + 1, act.tz, act.blk === 'wood' ? B.PLANK : act.blk === 'stone' ? B.BRICK : this.gm.items[act.blk].props.block);
        this.mem(a, `You built a ${act.blk} block at (${act.tx},${act.tz}).`);
        this.emit('build', { by: a.name, block: act.blk, x: act.tx, z: act.tz });
        return;
      }
    }
  }

  // ---------- views for the dashboard ----------
  brief(a) {
    return {
      id: a.id, name: a.name, sex: a.sex, gen: a.gen, x: a.x, z: a.z, y: this.world.ground(a.x, a.z),
      age: +this.ageDays(a).toFixed(1), adult: this.isAdult(a), color: a.color, expecting: !!a.expecting, role: a.role || '', trades: a.professions,
      act: a.act ? a.act.label : (a.thinking ? 'thinking…' : 'idle'),
      needs: Object.fromEntries(Object.entries(a.needs).map(([k, v]) => [k, Math.round(v)])),
      say: a.speech ? a.speech.text : null,
    };
  }
  detail(id) {
    const a = this.byId(id); if (!a) return null;
    return {
      ...this.brief(a), alive: a.alive, identity: a.identity, identityHistory: a.identityHistory, sheet: a.sheet,
      parents: a.parents.map(i => this.nameOf(i)), children: a.children.map(i => this.nameOf(i)),
      inv: a.inv, lessons: a.lessons, trust: a.trust, thoughts: a.thoughts.slice(-14), memories: a.memories.slice(-24),
      pending: a.pending.filter(p => p.expires > this.tick).map(p => p.name), cause: a.cause, built: a.built,
      roleHistory: a.roleHistory, sky: this.skyStats(a),
      knows: a.recipes.map(k => ({ name: this.gm.recipes[k]?.name || k, xp: a.xp[k] || 0 })),
      explored: this.exploredPct(a), memoryCount: a.memories.length, journal: a.journal.slice(-6), folder: 'data/' + this.agentDir(a),
      lifespanDays: +(a.lifespan / this.cfg.ticksPerDay).toFixed(1),
    };
  }
  snapshot() {
    const al = this.alive();
    return {
      tick: this.tick, day: this.day(), tod: (this.tick % this.cfg.ticksPerDay) / this.cfg.ticksPerDay,
      agents: al.map(a => this.brief(a)),
      pop: al.length, births: this.stats.births, deaths: this.stats.deaths,
      openPrayers: this.prayers.filter(p => p.status === 'open').length,
      angels: this.council.active().map(a => ({ id: a.id, name: a.name, color: a.color, seat: a.angel.seat })),
      maxGen: al.reduce((m, a) => Math.max(m, a.gen), 0), pregnancies: this.pregnancies.length,
    };
  }
  roster() {
    return this.agents.map(a => ({ id: a.id, name: a.name, sex: a.sex, gen: a.gen, alive: a.alive, color: a.color, angel: !!(a.angel && !a.angel.expelled), erased: !!a.erased, parents: a.parents.map(i => this.nameOf(i)), cause: a.cause, bornDay: Math.floor(a.bornTick / this.cfg.ticksPerDay) + 1 }));
  }

  // ---------- profiles on disk ----------
  // Layout (all inside the project's data folder):
  //   meta.json, world.json, <module>.json
  //   agents/<id>-<Name>/profile.json   who they are, needs, role, notes, what they have discovered
  //   agents/<id>-<Name>/memory.jsonl   everything they still remember
  agentDir(a) { return `agents/${a.id}-${safeName(a.name)}`; }
  save(store) {
    const wsz = this.world.sx * this.world.sz;
    store.json('meta.json', {
      v: 2, tick: this.tick, rng: this.rng.s, nextId: this.nextId, nextLedgerId: this.nextLedgerId, nextPrayerId: this.nextPrayerId,
      ledger: this.ledger, prayers: this.prayers, pregnancies: this.pregnancies, founding: this.founding,
      popHistory: this.popHistory, stats: this.stats,
    });
    store.json('world.json', { data: this.world.toBase64(), nodes: this.world.nodes, spawn: this.world.spawn, size: wsz });
    for (const m of Object.values(this.modules)) store.json(`${m.name}.json`, m.serialize());
    for (const a of this.agents) {
      const { memories, known, ...rest } = a;
      const dir = this.agentDir(a);
      store.json(`${dir}/profile.json`, { ...rest, thinking: false, reflecting: false, act: a.act && a.act.type !== 'move' ? a.act : null, known: b64(known) });
      store.lines(`${dir}/memory.jsonl`, memories);
    }
  }
  load(store) {
    const wc = this.cfg.world, o = store.readJSON('meta.json'), wj = store.readJSON('world.json');
    this.world = new World(wc.sx, wc.sy, wc.sz, wc.waterLevel);
    this.world.fromBase64(wj.data); this.world.nodes = wj.nodes; this.world.spawn = wj.spawn;
    this.tick = o.tick; this.rng.s = o.rng; this.nextId = o.nextId; this.nextLedgerId = o.nextLedgerId; this.nextPrayerId = o.nextPrayerId || 1;
    this.ledger = o.ledger; this.prayers = o.prayers || []; this.pregnancies = o.pregnancies;
    this.founding = o.founding; this.popHistory = o.popHistory; this.stats = o.stats;
    for (const m of Object.values(this.modules)) if (store.exists(`${m.name}.json`)) m.restore(store.readJSON(`${m.name}.json`));
    this.agents = [];
    for (const d of store.list('agents')) {
      const p = store.readJSON(`agents/${d}/profile.json`);
      p.known = unb64(p.known, wj.size);
      p.memories = store.exists(`agents/${d}/memory.jsonl`) ? store.readLines(`agents/${d}/memory.jsonl`) : [];
      this.agents.push(p);
    }
    this.agents.sort((x, y) => x.id - y.id);
    const [adam, eve] = this.founding.parents.map(id => this.byId(id));
    if (!this.founding.ready && adam && eve && adam.alive && eve.alive) this.designFounding(adam, eve);
  }
}
