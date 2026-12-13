// Angels and the Council.
//  - an adult mortal who dies may choose to become an Angel: unseen by the living, free of needs, a seat on the Council
//  - an Angel cannot change the world alone: it proposes, the Council votes, and only a majority makes it happen
//  - what changes (famine, abundance, floods, storms, gifts...) comes from each angel's life and character
//  - the Council can expel an angel (so can the God): expulsion is permanent, the profile is erased, no revival
//  - the engine bounds every change (strength, duration, cooldown) and a mercy rule protects a dwindling people
import { parseJSON } from './llm.js';
import { B } from './world.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi, d = lo) => (Number.isFinite(+v) ? clamp(+v, lo, hi) : d);
const STATS = ['hunger', 'thirst', 'energy', 'regrow', 'health_regen'];
const harmfulMod = (stat, mult) => ((stat === 'regrow' || stat === 'health_regen') ? mult < 1 : mult > 1);

const OPS_DOC = `Operations (the only ways the world can be changed; max 3 per motion):
{"op":"modifier","stat":"hunger|thirst|energy|regrow|health_regen","mult":0.25-4,"days":0.5-4}
   hunger/thirst/energy: mult>1 makes mortals lose it faster (famine, drought, storm), mult<1 slower.
   regrow: mult<1 makes bushes and trees regrow slower (famine), >1 faster (abundance).  health_regen: <1 slower healing (sickness), >1 faster.
{"op":"wither","type":"berries|tree","fraction":0.1-0.8}   (a share of the plants die back)
{"op":"bloom","type":"berries|tree","count":1-12}   (new plants appear)
{"op":"flood","x":N,"z":N,"radius":1-4}   (water swallows land there)    {"op":"raise","x":N,"z":N,"radius":1-4}   (water recedes into sand)
{"op":"gift","to":"<mortal name>","item":"berries|wood|stone","qty":1-5}    {"op":"heal","to":"<mortal name>"}
{"op":"omen","to":"all|<mortal name>","text":"<a sign or dream the mortals perceive>"}`;

export class Council {
  constructor(sim) {
    this.sim = sim; this.name = 'council';
    this.motions = []; this.nextMotion = 1; this.effects = []; this.nextEffect = 1; this.lastEnact = -1e9; this.history = [];
    this.m = { hunger: 1, thirst: 1, energy: 1, regrow: 1, health_regen: 1 };
  }
  get cfg() { return this.sim.cfg; }
  get day() { return this.cfg.ticksPerDay; }

  serialize() { return { motions: this.motions.slice(-60), nextMotion: this.nextMotion, effects: this.effects, nextEffect: this.nextEffect, lastEnact: this.lastEnact, history: this.history.slice(-60) }; }
  restore(o) { Object.assign(this, { motions: o.motions || [], nextMotion: o.nextMotion || 1, effects: o.effects || [], nextEffect: o.nextEffect || 1, lastEnact: o.lastEnact ?? -1e9, history: o.history || [] }); this.refresh(); }

  // ---------- who is on the Council ----------
  active() { return this.sim.agents.filter(a => a.angel && !a.angel.expelled); }
  byName(n) { const k = String(n || '').trim().toLowerCase(); return this.active().find(a => a.name.toLowerCase() === k); }
  seatsFree() { return this.cfg.angelSeats - this.active().length; }
  pushState() { this.sim.emit('council_state', this.state()); }
  state() {
    const sim = this.sim;
    return {
      seats: this.cfg.angelSeats,
      angels: this.active().map(a => ({
        id: a.id, name: a.name, color: a.color, seat: a.angel.seat, mandate: a.angel.mandate, since: a.angel.since,
        lastIntent: a.angel.lastIntent, motions: a.angel.motions, former: { gen: a.gen, cause: a.cause, role: a.role, identity: a.identity.slice(0, 140) },
      })),
      expelled: sim.agents.filter(a => a.angel && a.angel.expelled).map(a => ({ name: a.name, tick: a.angel.expelled, how: a.angel.how })),
      motions: this.motions.slice(-30),
      effects: this.effects.filter(e => e.until > sim.tick).map(e => ({ ...e, daysLeft: +((e.until - sim.tick) / this.day).toFixed(1) })),
      history: this.history.slice(-25),
    };
  }

  // ---------- active effects ----------
  refresh() {
    const m = { hunger: 1, thirst: 1, energy: 1, regrow: 1, health_regen: 1 };
    for (const e of this.effects) if (e.until > this.sim.tick) m[e.stat] *= e.mult;
    for (const k of STATS) m[k] = clamp(m[k], 0.25, 4);
    this.m = m;
  }
  step() {
    const sim = this.sim;
    if (sim.tick % 10 === 0) {
      const n = this.effects.length;
      this.effects = this.effects.filter(e => e.until > sim.tick);
      if (n !== this.effects.length) this.pushState();
    }
    this.refresh();
    for (const a of this.active()) { if (!a.angel.thinking && sim.tick >= a.angel.nextThink) this.think(a); }
    for (const m of this.motions) if (m.status === 'open') this.resolve(m);
  }

  // ---------- becoming an angel ----------
  onDeath(a, cause) {
    const sim = this.sim;
    if (a.angel || !sim.isAdult(a) || this.seatsFree() <= 0) return;
    const best = a.memories.slice().sort((p, q) => q.imp - p.imp).slice(0, 6).map(m => `- ${m.text}`).join('\n');
    sim.llm.enqueue({
      prio: 0, tier: 'wise', maxTokens: 260,
      messages: [
        { role: 'system', content: `You are ${a.name}. ${a.identity}\nYou have just died (${cause}). Beyond death a choice is offered: become an Angel, an unseen being who, together with the other Angels in a Council, may reshape the world of the living according to your experience and your nature (famine or plenty, floods, storms, gifts). Or pass into nothing. Choose as YOU would. Reply ONLY with JSON: {"ascend":true|false,"mandate":"<one sentence: what change you wish to bring to the world, shaped by your life>"}` },
        { role: 'user', content: `Your life: you died at ${sim.ageDays(a).toFixed(0)} days (${cause}); role: ${a.role || 'none'}; trades: ${a.professions.join(', ') || 'none'}; children: ${a.children.length}.\nWhat you learned: ${a.lessons.slice(-5).join(' | ') || 'little'}\nWhat you remember most:\n${best || '(nothing)'}\nDo you ascend?` },
      ],
      onDone: (text, err) => {
        const j = parseJSON(text);
        if (err || !j || !j.ascend) { if (j && !j.ascend) sim.emit('system', { text: `${a.name} chose to pass into nothing.` }); return; }
        if (this.seatsFree() <= 0 || a.angel) return;
        const used = new Set(this.active().map(x => x.angel.seat));
        let seat = 1; while (used.has(seat)) seat++;
        a.angel = { since: sim.tick, seat, mandate: str(j.mandate, 200) || 'To change the world as my life taught me.', nextThink: sim.tick + 30, thinking: false, inbox: [], lastIntent: '', motions: 0, thoughts: [] };
        sim.emit('ascend', { id: a.id, name: a.name, mandate: a.angel.mandate, cause, seat });
        this.tell(a, 'You are now an Angel. The living cannot see you. You may propose changes to the world; the Council decides.');
        this.pushState();
      },
    });
  }

  tell(a, text) { a.angel.inbox.push(str(text, 220)); if (a.angel.inbox.length > 12) a.angel.inbox.shift(); }
  tellAll(text, except) { for (const x of this.active()) if (x.id !== except) this.tell(x, text); }
  wake(soon = 6) { for (const x of this.active()) x.angel.nextThink = Math.min(x.angel.nextThink, this.sim.tick + soon); }

  // ---------- an angel thinks ----------
  digest(a, brief = false) {
    const sim = this.sim, w = sim.world, al = sim.alive(), tick = sim.tick;
    const avg = k => al.length ? Math.round(al.reduce((s, x) => s + x.needs[k], 0) / al.length) : 0;
    const bushes = w.nodes.filter(n => n.type === 'berries'), ripe = bushes.filter(n => n.amount > 0).length;
    const gens = {}; for (const x of al) gens[x.gen] = (gens[x.gen] || 0) + 1;
    const recent = sim.agents.filter(x => !x.alive && x.deathTick > tick - 2 * this.day).map(x => `${x.name} (${x.cause})`);
    const L = [];
    L.push(`Day ${sim.day()}. Mortals alive: ${al.length} (${al.filter(x => !sim.isAdult(x)).length} children); by generation ${Object.entries(gens).map(([g, n]) => `G${g}:${n}`).join(' ') || 'none'}.`);
    L.push(`Food: ${ripe} of ${bushes.length} berry bushes have fruit. Average hunger ${avg('hunger')}, thirst ${avg('thirst')}, energy ${avg('energy')}; ${al.filter(x => x.needs.hunger < 25 || x.needs.thirst < 25).length} are near starving.`);
    if (brief) {
      const act = this.effects.filter(e => e.until > tick);
      if (act.length) L.push('Changes already in force: ' + act.map(e => `${e.stat} x${e.mult}`).join('; ') + '.');
      return L.join('\n');
    }
    if (recent.length) L.push(`Recent deaths: ${recent.join(', ')}.`);
    const roles = al.filter(x => x.role).slice(0, 8).map(x => `${x.name}: ${x.role}`); if (roles.length) L.push(`Roles they chose: ${roles.join('; ')}.`);
    const trades = Object.keys(sim.gm.professions); if (trades.length) L.push(`Trades: ${trades.join(', ')}. Things they have invented: ${Object.keys(sim.gm.items).slice(0, 10).join(', ') || 'nothing yet'}.`);
    const led = sim.ledgerSummary().slice(0, 3); if (led.length) L.push('Their customs: ' + led.join(' '));
    const act = this.effects.filter(e => e.until > tick); if (act.length) L.push('Changes already in force: ' + act.map(e => `${e.stat} x${e.mult} (${((e.until - tick) / this.day).toFixed(1)} days left)`).join('; ') + '.');
    const others = this.active().filter(x => x.id !== a.id); if (others.length) L.push('Other Angels: ' + others.map(x => `${x.name}${x.angel.lastIntent ? ` (last wished: ${x.angel.lastIntent})` : ''}`).join('; ') + '.');
    const owed = this.unvoted(a); if (owed.length) L.push(`YOU MUST VOTE NOW on: ${owed.map(m => '#' + m.id).join(', ')}. Cast your vote before anything else.`);
    const open = this.motions.filter(m => m.status === 'open'); if (open.length) L.push('Open motions:\n' + open.map(m => `#${m.id} ${m.kind === 'expel' ? `EXPEL ${m.targetName}` : 'CHANGE'} by ${m.byName}: ${m.intent || m.reason} ${m.kind === 'change' ? JSON.stringify(m.ops) : ''} (yes ${Object.values(m.votes).filter(v => v).length}, no ${Object.values(m.votes).filter(v => v === false).length}; you ${m.votes[a.id] === undefined ? 'have NOT voted' : m.votes[a.id] ? 'voted yes' : 'voted no'})`).join('\n'));
    if (a.angel.inbox.length) { L.push('Heard in the Council:\n' + a.angel.inbox.map(t => `- ${t}`).join('\n')); a.angel.inbox = []; }
    const mine = a.memories.slice().sort((p, q) => q.imp - p.imp).slice(0, 4).map(m => `- ${m.text}`).join('\n'); if (mine) L.push('From your life:\n' + mine);
    L.push('What do you do?');
    return L.join('\n');
  }
  system(a) {
    const n = this.active().length;
    return `You are ${a.name}, an Angel. In life: ${a.identity}\nYou died and ascended. The living cannot see or hear you. Your mandate, in your own words: "${a.angel.mandate}". Your sole purpose is to change the environment of the living according to what you experienced and who you are: you may bring hardship or plenty, as your nature leads. You cannot act alone: every change is a motion that the Council of Angels (${n} members now) votes on, and a majority is needed. The Council may also expel an angel, forever.
If a motion awaits your vote you must vote on it first; a motion with two supporters and more yes than no passes when time runs out.
Reply ONLY with JSON: {"thought":"<private, max 25 words>","action":{...}}
Actions:
{"type":"propose","intent":"<why, in your character>","ops":[...]}   or   {"type":"propose","intent":"<why>","wish":"<free-form change you want, in plain words>"}
{"type":"vote","id":<motion number>,"support":true|false}
{"type":"say","text":"<to the other Angels>"}
{"type":"expel","target":"<angel name>","reason":"<why>"}
{"type":"watch"}   (do nothing, observe)
${OPS_DOC}`;
  }

  // When a vote is owed, ask only for the vote: short, focused, and impossible to skip.
  voteCall(a, m) {
    const sim = this.sim, g = a.angel; g.thinking = true;
    const what = m.kind === 'expel' ? `EXPEL the Angel ${m.targetName} forever (reason: ${m.reason})` : `${m.intent} — changes: ${JSON.stringify(m.ops)}`;
    const head = this.digest(a, true);
    sim.llm.enqueue({
      prio: 1, tier: 'wise', maxTokens: 120, valid: () => a.angel && !a.angel.expelled,
      messages: [
        { role: 'system', content: `You are ${a.name}, an Angel. In life: ${a.identity}\nYour mandate: "${g.mandate}". You sit on the Council of Angels and must vote on a motion, as YOU would, in keeping with your nature and what you lived. Reply ONLY with JSON: {"thought":"<max 20 words>","support":true|false}` },
        { role: 'user', content: `${head}\nMotion #${m.id} by ${m.byName}: ${what}\nDo you support it?` },
      ],
      onDone: (text, err) => {
        g.thinking = false; if (g.expelled) return;
        const j = parseJSON(text);
        if (err || !j || typeof j.support !== 'boolean') { g.nextThink = sim.tick + 30; return; }
        g.thoughts.push({ t: sim.tick, text: str(j.thought, 200), action: 'vote' });
        sim.emit('angel_thought', { id: a.id, name: a.name, text: str(j.thought, 200), action: 'vote' });
        this.vote(a, m.id, j.support);
        g.nextThink = sim.tick + 6;
      },
    });
  }

  think(a) {
    const owed = this.unvoted(a);
    if (owed.length) return this.voteCall(a, owed[0]);
    const g = a.angel; g.thinking = true;
    this.sim.llm.enqueue({
      prio: 1, tier: 'wise', maxTokens: 450, valid: () => a.angel && !a.angel.expelled,
      messages: [{ role: 'system', content: this.system(a) }, { role: 'user', content: this.digest(a) }],
      onDone: (text, err) => this.onThought(a, text, err),
    });
  }

  onThought(a, text, err) {
    const sim = this.sim, g = a.angel; if (!g || g.expelled) return;
    g.thinking = false;
    const j = parseJSON(text);
    if (err || !j || !j.action) { g.nextThink = sim.tick + 40; return; }
    const act = j.action, type = str(act.type, 12).toLowerCase();
    g.thoughts.push({ t: sim.tick, text: str(j.thought, 200), action: type }); if (g.thoughts.length > 20) g.thoughts.shift();
    sim.emit('angel_thought', { id: a.id, name: a.name, text: str(j.thought, 200), action: type });
    g.nextThink = sim.tick + Math.round(this.day * (type === 'watch' ? 0.6 : 0.4));
    if (type === 'propose') this.propose(a, act);
    else if (type === 'vote') this.vote(a, act.id, !!act.support);
    else if (type === 'say') { const t = str(act.text, 200); if (t) { this.tellAll(`${a.name}: "${t}"`, a.id); sim.emit('council_say', { name: a.name, text: t }); this.wake(15); } }
    else if (type === 'expel') this.proposeExpel(a, act);
  }

  // ---------- motions ----------
  // A motion waiting for this angel's vote comes before anything new.
  unvoted(a) { return this.motions.filter(m => m.status === 'open' && m.votes[a.id] === undefined && !(m.kind === 'expel' && m.target === a.id)); }
  propose(a, act) {
    const sim = this.sim, g = a.angel, intent = str(act.intent, 200);
    const owed = this.unvoted(a);
    if (owed.length) { g.nextThink = sim.tick + 10; return this.tell(a, `Vote on motion #${owed[0].id} before proposing anything new.`); }
    if (this.active().length < this.cfg.councilQuorum) return this.tell(a, `The Council needs at least ${this.cfg.councilQuorum} Angels to act.`);
    if (this.motions.some(m => m.status === 'open' && m.by === a.id)) return this.tell(a, 'You already have a motion before the Council.');
    if (sim.tick - this.lastEnact < this.day * 0.5) return this.tell(a, 'The world has only just been changed; the Council must let it settle.');
    const make = ops => {
      if (!ops.length) return this.tell(a, 'Your motion contained no valid change.');
      const m = { id: this.nextMotion++, kind: 'change', by: a.id, byName: a.name, intent, ops, votes: { [a.id]: true }, tick: sim.tick, status: 'open' };
      this.motions.push(m); g.lastIntent = intent; g.motions++;
      sim.emit('motion', { id: m.id, by: a.name, intent, ops: JSON.stringify(ops) });
      this.tellAll(`${a.name} proposes motion #${m.id}: ${intent} ${JSON.stringify(ops)}`, a.id);
      this.wake(8); this.pushState();
    };
    const ops = this.cleanOps(act.ops);
    if (ops.length) return make(ops);
    const wish = str(act.wish, 200);
    if (!wish) return this.tell(a, 'Your motion named no valid operation and no wish.');
    g.thinking = true;                                 // a Game Master turns a free-form wish into allowed operations
    sim.llm.enqueue({
      prio: 1, tier: 'wise', maxTokens: 350, valid: () => a.angel && !a.angel.expelled,
      messages: [
        { role: 'system', content: `You are the Game Master of a small voxel island. An Angel wishes to change the world. Translate the wish into at most 3 allowed operations with conservative magnitudes, or an empty list if it cannot be expressed. Reply ONLY with JSON {"ops":[...]}.\n${OPS_DOC}` },
        { role: 'user', content: `Wish: "${wish}"` },
      ],
      onDone: (text, err) => { g.thinking = false; const j = parseJSON(text); make(err || !j ? [] : this.cleanOps(j.ops)); },
    });
  }

  cleanOps(raw) {
    const out = [];
    for (const o of (Array.isArray(raw) ? raw : []).slice(0, 3)) {
      if (!o || typeof o !== 'object') continue;
      const op = str(o.op, 12).toLowerCase();
      if (op === 'modifier' && STATS.includes(o.stat)) out.push({ op, stat: o.stat, mult: +num(o.mult, 0.25, 4, 1).toFixed(2), days: +num(o.days, 0.5, 4, 1).toFixed(1) });
      else if ((op === 'wither' || op === 'bloom') && ['berries', 'tree'].includes(o.type)) out.push(op === 'wither' ? { op, type: o.type, fraction: +num(o.fraction, 0.1, 0.8, 0.3).toFixed(2) } : { op, type: o.type, count: Math.floor(num(o.count, 1, 12, 4)) });
      else if (op === 'flood' || op === 'raise') out.push({ op, x: Math.floor(num(o.x, 0, 999, 0)), z: Math.floor(num(o.z, 0, 999, 0)), radius: Math.floor(num(o.radius, 1, 4, 2)) });
      else if (op === 'gift' && o.to) out.push({ op, to: str(o.to, 24), item: ['berries', 'wood', 'stone'].includes(o.item) ? o.item : 'berries', qty: Math.floor(num(o.qty, 1, 5, 2)) });
      else if (op === 'heal' && o.to) out.push({ op, to: str(o.to, 24) });
      else if (op === 'omen' && o.text) out.push({ op, to: str(o.to, 24) || 'all', text: str(o.text, 160) });
    }
    return out;
  }

  proposeExpel(a, act) {
    const owed = this.unvoted(a);
    if (owed.length) { a.angel.nextThink = this.sim.tick + 10; return this.tell(a, `Vote on motion #${owed[0].id} before proposing anything new.`); }
    const sim = this.sim, t = this.byName(act.target), reason = str(act.reason, 200);
    if (this.active().length < 3) return this.tell(a, 'The Council needs at least three Angels to expel one.');
    if (!t || t.id === a.id) return this.tell(a, `There is no other Angel called "${str(act.target, 30)}".`);
    if (this.motions.some(m => m.status === 'open' && m.kind === 'expel' && m.target === t.id)) return this.tell(a, `${t.name} is already facing expulsion.`);
    const m = { id: this.nextMotion++, kind: 'expel', by: a.id, byName: a.name, target: t.id, targetName: t.name, reason, votes: { [a.id]: true }, tick: sim.tick, status: 'open' };
    this.motions.push(m);
    sim.emit('motion', { id: m.id, by: a.name, intent: `Expel ${t.name}: ${reason}`, ops: '' });
    this.tellAll(`${a.name} moves to EXPEL ${t.name}: ${reason} (motion #${m.id})`, a.id);
    this.wake(8); this.pushState();
  }

  vote(a, id, support) {
    const m = this.motions.find(x => x.id === Math.floor(+id));
    if (!m || m.status !== 'open') return this.tell(a, 'There is no such open motion.');
    if (m.kind === 'expel' && m.target === a.id) return this.tell(a, 'You cannot vote on your own expulsion.');
    m.votes[a.id] = support;
    this.sim.emit('council_vote', { by: a.name, id: m.id, support });
    this.resolve(m); this.pushState();
  }

  resolve(m) {
    if (m.status !== 'open') return;
    const sim = this.sim, el = this.active().filter(x => !(m.kind === 'expel' && x.id === m.target));
    const yes = el.filter(x => m.votes[x.id] === true).length, no = el.filter(x => m.votes[x.id] === false).length;
    const need = m.kind === 'change' ? Math.min(this.cfg.councilQuorum, el.length) : 2;
    if (yes > el.length / 2 && yes >= need) return this.pass(m);
    if (sim.tick > m.tick + 2 * this.day) {          // out of time: silence is consent, as long as enough Angels spoke for it
      if (yes >= need && yes > no) return this.pass(m);
      m.status = 'rejected'; this.record(m, 'expired'); this.tellAll(`Motion #${m.id} lapsed without enough support.`); this.pushState(); return;
    }
    if (no >= el.length / 2) { m.status = 'rejected'; this.record(m, 'rejected'); this.tellAll(`Motion #${m.id} was rejected.`); this.pushState(); }
  }
  record(m, how) { this.history.push({ tick: this.sim.tick, id: m.id, kind: m.kind, by: m.byName, text: m.intent || m.reason, how }); if (this.history.length > 80) this.history.shift(); }

  pass(m) {
    const sim = this.sim; m.status = 'passed';
    if (m.kind === 'expel') { const t = sim.byId(m.target); this.record(m, 'passed'); if (t && t.angel && !t.angel.expelled) this.expel(t, 'the Council'); return; }
    const res = this.apply(m.ops, m);
    m.result = res.applied.join('; ') || 'nothing took effect'; this.lastEnact = sim.tick;
    this.record(m, 'passed');
    this.tellAll(`Motion #${m.id} passed: ${m.result}`);
    this.pushState();
  }

  // ---------- expulsion: permanent, nothing is kept ----------
  expel(a, how) {
    const sim = this.sim, g = a.angel; if (!g || g.expelled) return;
    g.expelled = sim.tick; g.how = how; g.thinking = false;
    sim.emit('expel', { id: a.id, name: a.name, how });
    // erase the person: nothing of them can ever be revived
    a.memories = []; a.journal = []; a.lessons = []; a.thoughts = []; a.recalled = []; a.trust = {}; a.inbox = [];
    a.identityHistory = []; a.identity = '(erased)'; a.known = new Uint8Array(a.known.length);
    a.erased = true; g.inbox = []; g.thoughts = []; g.mandate = '(erased)'; g.lastIntent = '';
    for (const m of this.motions) if (m.status === 'open') { delete m.votes[a.id]; if (m.by === a.id || m.target === a.id) { m.status = 'void'; } }
    this.tellAll(`${a.name} was expelled by ${how}. They are gone forever.`);
    this.pushState();
  }
  godExpel(id) { const a = this.sim.byId(+id); if (a && a.angel && !a.angel.expelled) this.expel(a, 'the God'); }

  // ---------- applying a passed change to the world ----------
  apply(ops, m) {
    const sim = this.sim, w = sim.world, applied = [], notices = [];
    const pop = sim.alive().length, merciful = pop <= this.cfg.mercyPop;
    for (const o of ops) {
      const harmful = o.op === 'wither' || o.op === 'flood' || (o.op === 'modifier' && harmfulMod(o.stat, o.mult));
      if (harmful && merciful) { applied.push(`${o.op} refused (mercy: only ${pop} mortals remain)`); continue; }
      switch (o.op) {
        case 'modifier': {
          if (this.effects.filter(e => e.until > sim.tick).length >= 6) { applied.push('too many changes already in force'); break; }
          this.effects.push({ id: this.nextEffect++, stat: o.stat, mult: o.mult, until: sim.tick + Math.round(o.days * this.day), by: m.byName, motion: m.id, note: m.intent });
          applied.push(`${o.stat} x${o.mult} for ${o.days} days`);
          notices.push(this.narrate(o)); break;
        }
        case 'wither': {
          const pool = w.nodes.filter(n => n.type === o.type && (o.type === 'tree' || n.amount > 0));
          const k = Math.round(pool.length * o.fraction);
          for (let i = 0; i < k; i++) {
            const n = pool.splice(sim.rng.int(pool.length), 1)[0]; if (!n) break;
            if (o.type === 'berries') { n.amount = 0; n.readyAt = sim.tick + 400; const g = w.ground(n.x, n.z); if (w.get(n.x, g + 1, n.z) === B.BUSH) sim.setBlock(n.x, g + 1, n.z, B.BUSH_EMPTY); }
            else n.readyAt = sim.tick + 700;
          }
          applied.push(`${k} ${o.type === 'tree' ? 'trees' : 'bushes'} withered`); notices.push(this.narrate(o)); break;
        }
        case 'bloom': { const k = this.bloom(o.type, o.count); applied.push(`${k} new ${o.type === 'tree' ? 'trees' : 'bushes'} grew`); if (k) notices.push(this.narrate(o)); break; }
        case 'flood': case 'raise': { const k = this.reshape(o.op, o.x, o.z, o.radius); applied.push(`${o.op} changed ${k} tiles`); if (k) notices.push(this.narrate(o)); break; }
        case 'gift': {
          const t = sim.byName(o.to); if (!t) { applied.push(`no mortal called ${o.to}`); break; }
          t.inv[o.item] = (t.inv[o.item] || 0) + o.qty;
          sim.mem(t, `You find ${o.qty} ${o.item} in your hands, as if from nowhere.`, 8); sim.interrupt(t, false); applied.push(`${t.name} was given ${o.qty} ${o.item}`); break;
        }
        case 'heal': {
          const t = sim.byName(o.to); if (!t) { applied.push(`no mortal called ${o.to}`); break; }
          t.needs.health = 100; sim.mem(t, 'A warmth passes through you; your wounds are gone.', 8); applied.push(`${t.name} was healed`); break;
        }
        case 'omen': {
          const targets = o.to === 'all' ? sim.alive() : [sim.byName(o.to)].filter(Boolean);
          for (const t of targets) { t.inbox.push({ from: 'an omen', text: o.text, private: o.to !== 'all' }); sim.mem(t, `An omen: ${o.text}`, 8); sim.interrupt(t, true); }
          applied.push(`omen to ${o.to}`); break;
        }
      }
    }
    for (const t of notices.filter(Boolean)) for (const p of sim.alive()) sim.mem(p, `The world has changed: ${t}`, 8);
    this.refresh();
    sim.emit('world_change', { by: m.byName, intent: m.intent, applied: applied.join('; '), motion: m.id });
    return { applied };
  }

  narrate(o) {
    if (o.op === 'modifier') {
      const up = o.mult > 1;
      return { hunger: up ? 'Hunger gnaws harder than before.' : 'Food seems to sustain you longer.', thirst: up ? 'A dry heat makes thirst come quickly.' : 'A cool air makes thirst come slowly.',
        energy: up ? 'A heavy storm saps everyone\'s strength.' : 'A calm settles; you tire slowly.', regrow: up ? 'The land is fertile; plants grow fast.' : 'The land turns barren; plants barely regrow.',
        health_regen: up ? 'The air is healing.' : 'A sickly air hangs; wounds heal slowly.' }[o.stat];
    }
    return { wither: o.type === 'tree' ? 'Many trees sicken and stop giving wood.' : 'Many bushes wither and turn bare.', bloom: 'New plants have sprung up across the island.',
      flood: 'Water rises and swallows part of the land.', raise: 'Part of the water has receded, leaving sand.' }[o.op];
  }

  bloom(type, count) {
    const sim = this.sim, w = sim.world; let placed = 0;
    for (let i = 0; i < 300 && placed < count; i++) {
      const x = 2 + sim.rng.int(w.sx - 4), z = 2 + sim.rng.int(w.sz - 4), g = w.ground(x, z);
      if (w.groundBlock(x, z) !== B.GRASS || g < 6 || g > 9 || !w.walkable(x, z)) continue;
      if (w.nodes.some(n => Math.abs(n.x - x) <= (type === 'tree' ? 3 : 1) && Math.abs(n.z - z) <= (type === 'tree' ? 3 : 1))) continue;
      const id = w.nodes.length ? Math.max(...w.nodes.map(n => n.id)) + 1 : 1;
      if (type === 'berries') { sim.setBlock(x, g + 1, z, B.BUSH); w.nodes.push({ id, type, x, z, amount: 3, readyAt: 0 }); placed++; continue; }
      let clear = true;
      for (let dz = -1; dz <= 1 && clear; dz++) for (let dx = -1; dx <= 1; dx++) for (let k = 1; k <= 5; k++) if (w.get(x + dx, g + k, z + dz) !== 0) clear = false;
      if (!clear) continue;
      for (let k = 1; k <= 3; k++) sim.setBlock(x, g + k, z, B.LOG);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) sim.setBlock(x + dx, g + 4, z + dz, B.LEAVES);
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) sim.setBlock(x + dx, g + 5, z + dz, B.LEAVES);
      w.nodes.push({ id, type: 'tree', x, z, amount: 1, readyAt: 0 }); placed++;
    }
    return placed;
  }

  reshape(op, cx, cz, r) {
    const sim = this.sim, w = sim.world; let k = 0;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx, z = cz + dz;
      if (dx * dx + dz * dz > r * r || !w.inb(x, z)) continue;
      if (sim.alive().some(p => p.x === x && p.z === z)) continue;          // never directly under someone's feet
      const g = w.ground(x, z); if (g < 0) continue;
      if (op === 'flood' && w.groundBlock(x, z) !== B.WATER) {
        for (let y = g + 1; y <= g + 5; y++) if (w.get(x, y, z) !== 0) sim.setBlock(x, y, z, B.AIR);
        w.nodes = w.nodes.filter(n => !(n.x === x && n.z === z));
        sim.setBlock(x, g, z, B.WATER); k++;
      } else if (op === 'raise' && w.groundBlock(x, z) === B.WATER) { sim.setBlock(x, g, z, B.SAND); k++; }
    }
    return k;
  }
}
