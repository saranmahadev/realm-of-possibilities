// The Game Master: lets people attempt anything in plain words, and keeps the world consistent.
//  - the model judges a NEW kind of attempt once; the engine validates and bounds the result
//  - the ruling is saved in the Rulebook (items, recipes, resources), so the same attempt later costs nothing
//    and always gets the same answer
//  - specialised trades need a profession; a brand new profession needs the God's permission
//  - skill comes from doing: repetition makes people faster and more productive
import { parseJSON } from './llm.js';
import { WALKABLE, B } from './world.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi, d = lo) => (Number.isFinite(+v) ? clamp(+v, lo, hi) : d);
const nameKey = s => str(s, 40).toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
const wordsOf = s => new Set(nameKey(s).split(' ').filter(w => w.length > 2));
const BASE = { berries: { kind: 'food', props: { nutrition: 22 } }, wood: { kind: 'material', props: {} }, stone: { kind: 'material', props: {} } };

const GM_SYSTEM = `You are the Game Master of a small voxel island: berry bushes, trees, hills of stone, a sandy shore and a lake. The people have only simple hand tools and what they find. Judge what a person attempts. Be fair, concrete and a little strict: things cost materials and time, and nothing appears from nothing. Reply ONLY with JSON:
{"verdict":"ok|needs_profession|missing|impossible","reason":"<one short sentence the person will hear>",
 "profession":"<one-word trade if the attempt belongs to a specialised trade such as fisher, smith, healer, potter, teacher, farmer; omit for plain labour>",
 "recipe":{"name":"<name of what is made or done>","verb":"<present participle, e.g. weaving>","needs":{"<item>":N},"tools":["<item>"],"time":<ticks 4-160>,"yields":{"<item>":N}},
 "items":[{"name":"<a NEW item this creates>","kind":"food|drink|tool|material|structure|art","desc":"<short>","nutrition":0-45,"hydration":0-45,"energy":0-40,"heal":0-40,"tool":{"<resource type>":1.2-2.5},"durability":3-60,"block":{"color":"#rrggbb","walkable":false}}],
 "nodes":[{"type":"<resource>","item":"<item it gives>","where":"water|grass|sand|hill","count":1-8,"amount":1-5,"regrowDays":0.3-4}]}
Rules:
- Base items are berries, wood, stone. Every other ingredient must be an item listed below, otherwise the person is missing it: say "missing" and what they must first find or make.
- "recipe" is what the attempt turns into; always give inputs ("needs") unless the attempt is only a search for something (then use "nodes" to reveal a resource that really would exist on such an island, once).
- A specialised trade needs its "profession". Plain labour (carrying, digging, simple building with wood or stone) needs none.
- Food must cost real ingredients. Tools make gathering of a resource faster (the "tool" multipliers). A "structure" with a "block" can be placed in the world.
- Stone-age technology is fair game, so be GENEROUS with it: digging sticks, stone axes, knives and spears, wooden bowls and tools, baskets, rope and cloth from plant fibre, fire, simple shelters, wells dug by hand, clay pots once clay is found, drying or smoking food, simple medicine from plants. Allow these using wood, stone and things people have found. Refuse only what truly needs metal, machines, electricity or chemistry.
- Making a simple tool or object is plain labour and needs NO trade. A trade is only for a whole calling such as fisher, healer, potter, farmer, teacher or smith, and only when the attempt is that calling's own work.
- If the attempt is the same as something already in the Rulebook below, reuse that recipe's exact name.
- If it cannot be done on this island with these means, say "impossible".`;

export class GameMaster {
  constructor(sim) {
    this.sim = sim; this.name = 'rulebook';
    this.items = {}; this.recipes = {}; this.professions = {}; this.requests = []; this.nextReq = 1;
    this.rulings = []; this.refused = {}; this.nodeTypes = {}; this.blocks = {}; this.nextBlock = 20;
  }

  // ---------- persistence ----------
  serialize() {
    return { items: this.items, recipes: this.recipes, professions: this.professions, requests: this.requests, nextReq: this.nextReq,
      rulings: this.rulings.slice(-80), refused: this.refused, nodeTypes: this.nodeTypes, blocks: this.blocks, nextBlock: this.nextBlock };
  }
  restore(o) {
    Object.assign(this, { items: o.items || {}, recipes: o.recipes || {}, professions: o.professions || {}, requests: o.requests || [],
      nextReq: o.nextReq || 1, rulings: o.rulings || [], refused: o.refused || {}, nodeTypes: o.nodeTypes || {}, blocks: o.blocks || {}, nextBlock: o.nextBlock || 20 });
    for (const [id, b] of Object.entries(this.blocks)) if (b.walkable) WALKABLE.add(+id);
  }
  publicState() {
    return { items: this.items, recipes: this.recipes, professions: this.professions, requests: this.requests.slice(-40),
      rulings: this.rulings.slice(-40), nodeTypes: this.nodeTypes, blocks: this.blocks };
  }
  push() { this.sim.emit('rulebook', this.publicState()); }
  ruling(a, text, verdict, reason) {
    this.rulings.push({ tick: this.sim.tick, by: a.name, text: str(text, 120), verdict, reason: str(reason, 160) });
    if (this.rulings.length > 120) this.rulings.shift();
    this.sim.emit('ruling', { by: a.name, text: str(text, 120), verdict, reason: str(reason, 160) });
  }

  itemDef(name) { return this.items[name] || BASE[name] || null; }
  known(a) { return a.recipes.map(k => this.recipes[k]).filter(Boolean); }

  // ---------- an attempt ----------
  attempt(a, rawText) {
    const sim = this.sim, text = str(rawText, 160);
    if (text.length < 4) return sim.fail(a, 'You had nothing in mind to try.');
    const key = nameKey(text);
    if (this.refused[key]) { this.ruling(a, text, 'impossible', this.refused[key]); return sim.fail(a, `(Game Master) ${this.refused[key]}`); }
    const hit = this.match(text);
    if (hit) return this.startRecipe(a, hit);
    if (a.gmBusy) return sim.fail(a, 'You are still working out your last idea.');
    a.gmBusy = true;
    a.act = { type: 'attempt', label: 'working out how', until: sim.tick + 600 };
    sim.llm.enqueue({
      prio: 1, tier: 'wise', maxTokens: 700, valid: () => a.alive,
      messages: [{ role: 'system', content: GM_SYSTEM }, { role: 'user', content: this.briefing(a, text) }],
      onDone: (out, err) => {
        a.gmBusy = false;
        if (a.act && a.act.type === 'attempt') a.act = null;
        if (!a.alive) return;
        const j = parseJSON(out);
        if (err || !j) { sim.emit('llm_error', { where: `Game Master judging ${a.name}`, error: String(err?.message || 'unparseable reply') }); return sim.fail(a, '(Game Master) You could not work out how to go about that.'); }
        this.resolve(a, text, key, j);
      },
    });
  }

  briefing(a, text) {
    const sim = this.sim, inv = this.invText(a);
    const items = Object.values(this.items).map(i => `${i.name} (${i.kind})`).join(', ') || 'none yet';
    const recs = Object.values(this.recipes).map(r => `${r.name}: ${Object.entries(r.needs).map(([k, v]) => v + ' ' + k).join(', ') || 'nothing'} -> ${Object.entries(r.yields).map(([k, v]) => v + ' ' + k).join(', ')}${r.profession ? ' [' + r.profession + ']' : ''}`).join('\n') || 'none yet';
    const res = Object.keys(this.nodeTypes).join(', ') || 'none yet';
    const profs = Object.keys(this.professions).join(', ') || 'none yet';
    return `Items that exist: ${items}\nResource types already revealed: ${res}\nRulebook recipes:\n${recs}\nTrades that exist: ${profs}\n\n${a.name} (trades: ${a.professions.join(', ') || 'none'}) carries: ${inv}.\nTerrain next to them: ${this.terrain(a)}.\nAttempt: "${text}"`;
  }
  terrain(a) {
    const w = this.sim.world, seen = new Set();
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const b = w.groundBlock(a.x + dx, a.z + dz);
      seen.add({ [B.WATER]: 'lake water', [B.SAND]: 'sand', [B.GRASS]: 'grass', [B.STONE]: 'stone hill', [B.DIRT]: 'bare earth' }[b] || '');
    }
    return [...seen].filter(Boolean).join(', ') || 'open ground';
  }
  invText(a) { const e = Object.entries(a.inv).filter(([, v]) => v > 0); return e.length ? e.map(([k, v]) => `${v} ${k}`).join(', ') : 'nothing'; }

  // Same attempt in different words? Match against the Rulebook so rulings stay consistent and free.
  match(text) {
    const t = wordsOf(text); if (!t.size) return null;
    let best = null, bs = 0;
    for (const r of Object.values(this.recipes)) {
      const rw = wordsOf(r.name); if (!rw.size) continue;
      let k = 0; for (const w of rw) if (t.has(w)) k++;
      const s = k / rw.size;
      if (s >= 0.99 && rw.size > bs) { best = r; bs = rw.size; }
    }
    return best;
  }

  // ---------- validate and apply a ruling ----------
  resolve(a, text, key, j) {
    const sim = this.sim, verdict = str(j.verdict, 20).toLowerCase(), reason = str(j.reason, 160) || 'That does not work here.';
    if (verdict === 'impossible') { this.refused[key] = reason; this.ruling(a, text, 'impossible', reason); return sim.fail(a, `(Game Master) ${reason}`); }
    if (verdict === 'missing') { this.ruling(a, text, 'missing', reason); return sim.fail(a, `(Game Master) ${reason}`); }
    let prof = nameKey(j.profession).split(' ')[0] || '';
    if (['none', 'null', 'na', 'no', 'nothing', 'any', 'n'].includes(prof)) prof = '';
    if (verdict === 'needs_profession' && !prof) { this.ruling(a, text, 'missing', reason); return sim.fail(a, `(Game Master) ${reason}`); }
    const allowed = verdict === 'ok' && (!prof || a.professions.includes(prof));
    // Items and the recipe are saved either way (so the ruling is remembered); resources only appear if the attempt really happens.
    const made = this.absorb(a, j, prof, allowed);
    if (verdict === 'needs_profession' || (prof && !a.professions.includes(prof))) {
      const p = prof || 'tradesperson';
      const hint = this.professions[p] ? `You could take up the trade of ${p} (request_profession).` : `That is the trade of a ${p}. It does not exist yet; you may pray to the sky for permission (request_profession).`;
      this.ruling(a, text, 'needs_profession', `${reason} [${p}]`);
      return sim.fail(a, `(Game Master) ${reason} ${hint}`);
    }
    if (made.discovered) {
      this.ruling(a, text, 'discovered', reason);
      sim.mem(a, `(Game Master) ${reason} You have found a new kind of resource: ${made.discovered}.`, 8);
      sim.emit('discovery', { by: a.name, what: made.discovered });
      this.push();
      return sim.setAct(a, 'wait', 6, 'searching');
    }
    if (!made.recipe) { this.ruling(a, text, 'missing', reason); return sim.fail(a, `(Game Master) ${reason}`); }
    this.ruling(a, text, 'ok', reason);
    this.push();
    this.startRecipe(a, made.recipe);
  }

  // Bounds are enforced here, not trusted to the model.
  absorb(a, j, prof, allowNodes = true) {
    const sim = this.sim, out = { recipe: null, discovered: '' };
    for (const raw of (Array.isArray(j.items) ? j.items : []).slice(0, 3)) {
      const name = nameKey(raw.name); if (!name || BASE[name] || this.items[name]) continue;
      const kind = ['food', 'drink', 'tool', 'material', 'structure', 'art'].includes(raw.kind) ? raw.kind : 'material';
      const props = {};
      if (raw.nutrition) props.nutrition = num(raw.nutrition, 0, 45);
      if (raw.hydration) props.hydration = num(raw.hydration, 0, 45);
      if (raw.energy) props.energy = num(raw.energy, 0, 40);
      if (raw.heal) props.heal = num(raw.heal, 0, 40);
      if (raw.tool && typeof raw.tool === 'object') {
        props.tool = {};
        for (const [res, m] of Object.entries(raw.tool).slice(0, 3)) props.tool[nameKey(res).replace(/ /g, '_')] = num(m, 1, 2.5, 1.5);
      }
      if (kind === 'tool' || props.tool) props.durability = num(raw.durability, 3, 60, 20);
      if (raw.block && kind === 'structure') props.block = this.newBlock(name, raw.block);
      this.items[name] = { key: name, name, kind, desc: str(raw.desc, 100), props, by: a.name, tick: sim.tick };
      sim.emit('invention', { by: a.name, item: name, kind });
    }
    // A ruling that makes something is about making it; only a pure search reveals new resources.
    const makesSomething = j.recipe && typeof j.recipe === 'object' && j.recipe.yields && Object.keys(j.recipe.yields).length > 0;
    if (allowNodes && !makesSomething) for (const raw of (Array.isArray(j.nodes) ? j.nodes : []).slice(0, 2)) {
      const d = this.addNodes(raw);
      if (d) out.discovered = d;
    }
    const r = j.recipe;
    if (r && typeof r === 'object' && nameKey(r.name)) {
      const needs = {}, yields = {};
      for (const [k, v] of Object.entries(r.needs || {}).slice(0, 3)) { const n = nameKey(k); if (n) needs[n] = Math.floor(num(v, 1, 8)); }
      for (const [k, v] of Object.entries(r.yields || {}).slice(0, 2)) { const n = nameKey(k); if (n) yields[n] = Math.floor(num(v, 1, 6)); }
      const tools = (Array.isArray(r.tools) ? r.tools : []).slice(0, 2).map(nameKey).filter(Boolean);
      const name = nameKey(r.name);
      // Every ingredient, tool and product must be a real item (or a resource type that really exists).
      const real = n => !!this.itemDef(n);
      const unknown = [...Object.keys(needs), ...tools].filter(n => !real(n));
      const unmade = Object.keys(yields).filter(n => !real(n));
      if (!unknown.length && !unmade.length && Object.keys(yields).length) {
        // No free lunch: food has to be paid for with ingredients or real time.
        const food = Object.entries(yields).reduce((s, [k, q]) => s + (this.itemDef(k).props?.nutrition || 0) * q, 0);
        const paid = Object.values(needs).reduce((s, q) => s + q, 0);
        const time = Math.round(num(r.time, 4, 160, 20));
        if (food <= 30 * paid + (time >= 60 ? 15 : 0)) {
          const rec = this.recipes[name] || {
            key: name, name, verb: str(r.verb, 24) || 'working on', needs, tools, yields, time, profession: prof,
            by: a.name, tick: sim.tick, uses: 0,
          };
          this.recipes[name] = rec;
          out.recipe = rec;
        }
      }
    }
    return out;
  }

  newBlock(name, b) {
    const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color)) ? String(b.color) : '#9a7b4f';
    const id = this.nextBlock++;
    if (id > 250) return 0;
    this.blocks[id] = { id, name, color, walkable: !!b.walkable };
    if (b.walkable) WALKABLE.add(id);
    this.sim.emit('palette', { blocks: this.blocks });
    return id;
  }

  addNodes(n) {
    const sim = this.sim, w = sim.world;
    const type = nameKey(n.type).replace(/ /g, '_'), item = nameKey(n.item) || type.replace(/_/g, ' ');
    if (!type || ['berries', 'tree', 'stone'].includes(type)) return '';
    if (w.nodes.length > 220 || w.nodes.filter(x => x.type === type).length >= 30) return '';
    if (!this.items[item] && !BASE[item]) {
      this.items[item] = { key: item, name: item, kind: 'material', desc: str(n.desc, 80), props: {}, by: 'the land', tick: sim.tick };
    }
    const where = ['water', 'grass', 'sand', 'hill'].includes(n.where) ? n.where : 'grass';
    const want = { water: B.WATER, grass: B.GRASS, sand: B.SAND, hill: B.STONE }[where];
    const count = Math.floor(num(n.count, 1, 8, 3)), amount = Math.floor(num(n.amount, 1, 5, 3));
    const regrow = Math.round(num(n.regrowDays, 0.3, 4, 1) * sim.cfg.ticksPerDay);
    let bid = 0;
    if (where !== 'water') {
      bid = Object.values(this.blocks).find(b => b.name === `${type} source`)?.id
        || this.newBlock(`${type} source`, { color: `#${[...type].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(6, '0').slice(-6)}`, walkable: false });
    }
    let placed = 0;
    for (let i = 0; i < 400 && placed < count; i++) {
      const x = 1 + sim.rng.int(w.sx - 2), z = 1 + sim.rng.int(w.sz - 2);
      if (w.groundBlock(x, z) !== want) continue;
      if (w.nodes.some(o => o.x === x && o.z === z)) continue;
      if (where === 'water') {
        // must be reachable from the shore: a walkable neighbour
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => w.walkable(x + dx, z + dz))) continue;
      } else if (!w.walkable(x, z)) continue;
      w.nodes.push({ id: w.nodes.length ? Math.max(...w.nodes.map(o => o.id)) + 1 : 1, type, item, x, z, amount, max: amount, readyAt: 0, regrow });
      if (where !== 'water') sim.setBlock(x, w.ground(x, z) + 1, z, bid);
      placed++;
    }
    if (!placed) return '';
    this.nodeTypes[type] = { type, item, where, regrowDays: +(regrow / sim.cfg.ticksPerDay).toFixed(2) };
    return `${type} (${where})`;
  }

  // ---------- doing a recipe ----------
  startRecipe(a, r) {
    const sim = this.sim;
    if (r.profession && !a.professions.includes(r.profession)) {
      const hint = this.professions[r.profession] ? `You could take up the trade of ${r.profession}.` : `It does not exist yet; pray to the sky for permission.`;
      return sim.fail(a, `(Game Master) ${r.name} is the work of a ${r.profession}. ${hint}`);
    }
    const lack = [...Object.entries(r.needs).filter(([k, v]) => (a.inv[k] || 0) < v).map(([k, v]) => `${v} ${k}`),
      ...r.tools.filter(t => !(a.inv[t] > 0)).map(t => `a ${t}`)];
    if (lack.length) return sim.fail(a, `(Game Master) To ${r.name} you need ${lack.join(', ')}.`);
    if (!a.recipes.includes(r.key)) { a.recipes.push(r.key); sim.mem(a, `You worked out how to make: ${r.name}.`, 7); }
    const xp = a.xp[r.key] || 0, quick = xp >= 5 ? 0.7 : xp >= 2 ? 0.85 : 1;
    sim.setAct(a, 'craft', Math.max(3, Math.round(r.time * quick)), `${r.verb} ${r.name}`, { key: r.key });
  }

  finishCraft(a, act) {
    const sim = this.sim, r = this.recipes[act.key];
    if (!r) return;
    const lack = Object.entries(r.needs).some(([k, v]) => (a.inv[k] || 0) < v) || r.tools.some(t => !(a.inv[t] > 0));
    if (lack) return sim.mem(a, `You ran short of materials while making ${r.name}.`);
    for (const [k, v] of Object.entries(r.needs)) a.inv[k] -= v;
    for (const t of r.tools) this.wear(a, t);
    const xp = a.xp[r.key] = (a.xp[r.key] || 0) + 1;
    const bonus = xp >= 10 ? 1 : 0;              // a master gets more out of the same materials
    const got = [];
    for (const [k, v] of Object.entries(r.yields)) { a.inv[k] = (a.inv[k] || 0) + v + bonus; got.push(`${v + bonus} ${k}`); }
    r.uses++;
    sim.mem(a, `You made ${got.join(', ')} (${r.name}${xp >= 10 ? ', as a master' : xp >= 5 ? ', skilled now' : ''}).`, 5);
    sim.emit('craft', { by: a.name, recipe: r.name, got: got.join(', '), xp });
  }

  // Tools multiply a harvest and eventually wear out.
  toolMult(a, resource) {
    let best = 1, tool = null;
    for (const [k, v] of Object.entries(a.inv)) {
      if (!(v > 0)) continue;
      const m = this.items[k]?.props?.tool?.[resource];
      if (m && m > best) { best = m; tool = k; }
    }
    return { mult: best, tool };
  }
  wear(a, item) {
    const d = this.items[item]?.props?.durability; if (!d) return;
    a.wear[item] = (a.wear[item] || 0) + 1;
    if (a.wear[item] >= d) { a.inv[item]--; a.wear[item] = 0; this.sim.mem(a, `Your ${item} wore out.`, 4); }
  }

  eat(a, itemName) {
    const sim = this.sim, name = nameKey(itemName) || 'berries', def = this.itemDef(name), p = def?.props || {};
    if (!def || !(a.inv[name] > 0)) return false;
    if (!p.nutrition && !p.hydration && !p.energy && !p.heal) return false;
    a.inv[name]--;
    const n = a.needs;
    n.hunger = clamp(n.hunger + (p.nutrition || 0), 0, 100); n.thirst = clamp(n.thirst + (p.hydration || 0), 0, 100);
    n.energy = clamp(n.energy + (p.energy || 0), 0, 100); n.health = clamp(n.health + (p.heal || 0), 0, 100);
    sim.mem(a, `You ${def.kind === 'drink' ? 'drank' : 'ate'} ${name}.`);
    return true;
  }

  // ---------- teaching ----------
  teach(a, act) {
    const sim = this.sim, t = sim.byName(act.to);
    if (!t || t.id === a.id) return sim.fail(a, `There is no one called "${str(act.to, 30)}" to teach.`);
    if (Math.hypot(a.x - t.x, a.z - t.z) > 4) return sim.fail(a, `${t.name} is too far away to teach.`);
    const w = wordsOf(act.what), r = this.known(a).find(r => { const rw = wordsOf(r.name); return [...rw].every(x => w.has(x)); });
    if (!r) return sim.fail(a, `You do not know how to make anything like "${str(act.what, 40)}".`);
    if (t.recipes.includes(r.key)) return sim.fail(a, `${t.name} already knows how to make ${r.name}.`);
    t.recipes.push(r.key);
    t.trust[a.name] = clamp((t.trust[a.name] || 0) + 2, -10, 10);
    sim.mem(a, `You taught ${t.name} how to make ${r.name}.`, 7); sim.mem(t, `${a.name} taught you how to make ${r.name}.`, 7);
    sim.emit('teach', { from: a.name, to: t.name, recipe: r.name });
    sim.interrupt(t, false);
    sim.setAct(a, 'teach', 8, `teaching ${t.name}`);
  }

  // ---------- professions: new callings need the God's permission ----------
  requestProfession(a, act) {
    const sim = this.sim, prof = nameKey(act.profession).split(' ')[0], why = str(act.why, 160);
    if (!prof) return sim.fail(a, 'You did not say which calling you want.');
    if (a.professions.includes(prof)) return sim.fail(a, `You already practise the trade of ${prof}.`);
    const existing = this.professions[prof];
    if (existing) {
      a.professions.push(prof); existing.holders.push(a.id);
      sim.mem(a, `You took up the trade of ${prof}.`, 7);
      sim.emit('profession', { name: a.name, profession: prof, how: 'took up' });
      this.push();
      return sim.setAct(a, 'wait', 6, `becoming a ${prof}`);
    }
    if (this.requests.some(r => r.by === a.id && r.profession === prof && r.status === 'open')) return sim.fail(a, `You have already asked the sky to let you be a ${prof}.`);
    if (this.requests.filter(r => r.by === a.id && r.status === 'open').length >= 2) return sim.fail(a, 'Your earlier requests to the sky are still unanswered.');
    const r = { id: this.nextReq++, by: a.id, byName: a.name, profession: prof, why, tick: sim.tick, status: 'open', note: '' };
    this.requests.push(r);
    sim.mem(a, `You asked the sky for permission to follow a new calling: ${prof}. "${why}"`, 8);
    sim.emit('profession_request', { id: r.id, by: a.name, profession: prof, why });
    this.push();
    sim.setAct(a, 'pray', 4, 'asking the sky');
  }

  // The human decides. Granting creates the trade for everyone; denial is final for now.
  decide(id, grant, note) {
    const sim = this.sim, r = this.requests.find(q => q.id === +id);
    if (!r || r.status !== 'open') return;
    r.status = grant ? 'granted' : 'denied'; r.note = str(note, 160);
    const a = sim.byId(r.by);
    if (grant) {
      this.professions[r.profession] = { name: r.profession, desc: r.why, by: 'the Voice', tick: sim.tick, holders: [r.by] };
      if (a && !a.professions.includes(r.profession)) a.professions.push(r.profession);
    }
    if (a && a.alive) {
      const text = grant ? `You have permission: be a ${r.profession}.${r.note ? ' ' + r.note : ''}` : `No.${r.note ? ' ' + r.note : ''}`;
      a.inbox.push({ from: 'a Voice from the sky', text, private: true });
      sim.mem(a, `A Voice from the sky ${grant ? `granted you the calling of ${r.profession}` : `refused your request to be a ${r.profession}`}.${r.note ? ' It said: ' + r.note : ''}`, 9);
      if (a.act && !['craft', 'gather', 'build'].includes(a.act.type)) a.act = null;
    }
    sim.emit('profession_decision', { by: r.byName, profession: r.profession, granted: !!grant, note: r.note });
    this.push();
  }
}
