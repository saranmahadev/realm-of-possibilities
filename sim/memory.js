// Human-like memory. Nothing is remembered perfectly:
//  - every memory has an importance; important things last, trivia fades
//  - recall is cue-driven: what you are reminded of (people, needs, words) surfaces, the rest stays buried
//  - repetitive routine is folded into a vague gist, and the weakest memories are eventually forgotten
//  - details come back on demand (the `recall` action), so knowledge is discovered progressively, not dumped
const STOP = new Set('that this with from have your were what when where they them then than there their about into over just also been will would could should does doing done like some more most very much many make made take took gave give said says feel felt know knew want need needs only still even each other here after before again because while which being'.split(' '));
export const words = text => [...new Set((String(text).toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).filter(w => !STOP.has(w)))].slice(0, 14);
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export function rate(text) {
  if (/\b(died|death|born|killed|starv|ascend|expel|angel|famine|plague|flood)/i.test(text)) return 9;
  if (/Voice from the sky|called out to the sky|answered your call|permission|profession/i.test(text)) return 8;
  if (/\b(declared|endorsed|opposed|child|pregnan|proposes?|accepted?|learned|taught|discovered|invented)/i.test(text)) return 7;
  if (/\b(gave|gave you|built|crafted|made|planted)\b/i.test(text)) return 5;
  if (/\b(said|asks?|told)\b/i.test(text)) return 4;
  if (/\(Failed\)/.test(text)) return 2;
  if (/\b(picked|drank|ate|chopped|mined|woke|slept|arrived|already)\b/i.test(text)) return 1;
  return 3;
}

export class Memory {
  constructor(sim, cap = 220) { this.sim = sim; this.cap = cap; }

  add(a, text, imp, kind = 'event') {
    text = str(text, 240);
    if (!text) return;
    a.memSeq = (a.memSeq || 0) + 1;
    a.memories.push({ id: a.memSeq, t: this.sim.tick, text, imp: imp ?? rate(text), kind, w: words(text), r: 0 });
    if (a.memories.length > this.cap + 40) this.consolidate(a);
  }

  // How strongly a memory comes to mind right now (0..~1.5).
  score(m, cue, now) {
    const day = this.sim.cfg.ticksPerDay;
    const recency = Math.exp(-(now - m.t) / (day * (0.7 + m.imp * 0.35)));
    let rel = 0;
    if (cue && cue.size) { let k = 0; for (const w of m.w) if (cue.has(w)) k++; rel = Math.min(1, k / 2); }
    return 0.35 * recency + 0.35 * (m.imp / 10) + 0.55 * rel + Math.min(0.15, m.r * 0.03);
  }

  // Top-k memories brought to mind by the cue words. Remembering strengthens a memory (rehearsal).
  recall(a, cueWords, k = 4, exclude = null, deliberate = false) {
    const cue = new Set(cueWords || []), now = this.sim.tick, floor = deliberate ? 0.1 : 0.3;
    const scored = [];
    for (const m of a.memories) {
      if (exclude && exclude.has(m.id)) continue;
      let hit = false;
      for (const w of m.w) if (cue.has(w)) { hit = true; break; }
      if (!hit) continue;                         // a memory only surfaces when something reminds you of it
      const s = this.score(m, cue, now);
      if (s >= floor) scored.push([s, m]);
    }
    scored.sort((p, q) => q[0] - p[0]);
    const out = scored.slice(0, k).map(x => x[1]);
    for (const m of out) m.r++;
    return out;
  }

  when(m) { return `day ${Math.floor(m.t / this.sim.cfg.ticksPerDay) + 1}`; }

  // The memory section of a thinking prompt: fresh events, cue-triggered older ones, deliberate recall, own notes.
  promptBlock(a, cueWords) {
    const lines = [];
    const work = a.memories.slice(-6);
    if (work.length) lines.push('Just now:\n' + work.map(m => `- ${m.text}`).join('\n'));
    const ex = new Set(work.map(m => m.id));
    const cued = this.recall(a, cueWords, 4, ex);
    if (cued.length) lines.push('This reminds you of:\n' + cued.map(m => `- (${this.when(m)}) ${m.text}`).join('\n'));
    if (a.recalled && a.recalled.length) { lines.push('You deliberately recall:\n' + a.recalled.map(t => `- ${t}`).join('\n')); a.recalled = []; }
    if (a.journal.length) lines.push('Notes you wrote for yourself:\n' + a.journal.slice(-3).map(j => `- ${j.text}`).join('\n'));
    return lines.join('\n');
  }

  // Fold repetitive routine into a gist, then let the weakest memories fade.
  consolidate(a) {
    const day = this.sim.cfg.ticksPerDay, now = this.sim.tick;
    const old = a.memories.filter(m => m.kind === 'event' && m.imp <= 2 && now - m.t > day * 0.5);
    const groups = new Map();
    for (const m of old) { const key = m.text.replace(/\d+/g, '#').replace(/\(\d+,\d+\)/g, '').slice(0, 22); (groups.get(key) || groups.set(key, []).get(key)).push(m); }
    const drop = new Set();
    for (const [, g] of groups) {
      if (g.length < 4) continue;
      for (const m of g) drop.add(m.id);
      const sample = g[0].text.replace(/^\(Failed\)\s*/, '');
      a.memSeq++;
      a.memories.push({ id: a.memSeq, t: g[g.length - 1].t, text: `Over time you often did this (${g.length} times): ${sample}`, imp: 2, kind: 'gist', w: words(sample), r: 0 });
    }
    if (drop.size) a.memories = a.memories.filter(m => !drop.has(m.id));
    if (a.memories.length > this.cap) {
      const none = new Set();
      const ranked = a.memories.map(m => [this.score(m, none, now) + (m.imp >= 7 ? 5 : 0), m]).sort((p, q) => p[0] - q[0]);
      const gone = new Set(ranked.slice(0, a.memories.length - this.cap).map(x => x[1].id));
      a.memories = a.memories.filter(m => !gone.has(m.id));
    }
    a.memories.sort((p, q) => p.t - q.t || p.id - q.id);
  }
}
