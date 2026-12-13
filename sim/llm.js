// A pool of model servers (llama.cpp / any OpenAI-compatible endpoint) behind one priority queue.
// Hardware is the world's scarcity: more endpoints or more parallel slots means more minds can think at once.
// Everything the agents "think" goes through here, so it is also the single place to abort.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ROLES = ['any', 'mind', 'wise'];      // wise = reserved for the Game Master, the Council and the founders' big decisions

export class LLM {
  constructor(cfg) {
    this.cfg = cfg;                          // { url, model, concurrency, timeoutMs, temperature, maxTokens }
    this.queue = [];
    this.paused = false;
    this.seq = 0; this.nextId = 1;
    this.master = new AbortController();
    this.stats = { ok: 0, err: 0, avgMs: 0, lastError: '' };
    this.times = [];                         // completion timestamps, for calls per minute
    this.pool = [];
    this.add({ name: 'local', url: cfg.url, model: cfg.model, concurrency: cfg.concurrency, role: 'any' });
    this.health = setInterval(() => this.checkHealth(), 20000); this.health.unref?.();
  }

  // ---------- the pool ----------
  get inflight() { return this.pool.reduce((s, e) => s + e.inflight, 0); }
  add(o) {
    const url = String(o.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('endpoint must be an http(s) URL');
    const e = {
      id: this.nextId++, name: String(o.name || '').trim().slice(0, 24) || `server ${this.nextId - 1}`, url,
      model: String(o.model || '').trim().slice(0, 80), concurrency: clamp(Math.floor(+o.concurrency || 1), 1, 16),
      role: ROLES.includes(o.role) ? o.role : 'any', enabled: o.enabled !== false,
      inflight: 0, ok: 0, err: 0, avgMs: 0, lastError: '', failStreak: 0, downUntil: 0,
    };
    this.pool.push(e); this.pump();
    return e;
  }
  remove(id) {
    if (this.pool.length <= 1) return false;
    const i = this.pool.findIndex(e => e.id === +id); if (i < 0) return false;
    this.pool.splice(i, 1); return true;
  }
  patch(id, p) {
    const e = this.pool.find(x => x.id === +id); if (!e) return false;
    if (p.concurrency != null) e.concurrency = clamp(Math.floor(+p.concurrency || 1), 1, 16);
    if (ROLES.includes(p.role)) e.role = p.role;
    if (p.enabled != null) e.enabled = !!p.enabled;
    if (typeof p.name === 'string' && p.name.trim()) e.name = p.name.trim().slice(0, 24);
    this.pump(); return true;
  }
  setDials(d) {
    if (d.maxTokens != null) this.cfg.maxTokens = clamp(Math.floor(+d.maxTokens || 260), 80, 900);
    if (d.temperature != null) this.cfg.temperature = clamp(+d.temperature || 0.85, 0.1, 1.5);
  }
  config() { return { endpoints: this.pool.map(({ name, url, model, concurrency, role, enabled }) => ({ name, url, model, concurrency, role, enabled })), maxTokens: this.cfg.maxTokens, temperature: this.cfg.temperature }; }
  applyConfig(o) {
    if (Array.isArray(o.endpoints) && o.endpoints.length) { this.pool = []; for (const e of o.endpoints) { try { this.add(e); } catch { /* skip a bad saved entry */ } } }
    this.setDials(o);
  }
  snapshot() {
    const now = Date.now(); this.times = this.times.filter(t => now - t < 60000);
    return {
      endpoints: this.pool.map(e => ({ id: e.id, name: e.name, url: e.url, model: e.model, concurrency: e.concurrency, role: e.role, enabled: e.enabled, inflight: e.inflight, ok: e.ok, err: e.err, avgMs: Math.round(e.avgMs), lastError: e.lastError, up: e.downUntil <= now })),
      maxTokens: this.cfg.maxTokens, temperature: this.cfg.temperature, perMinute: this.times.length,
      slots: this.pool.filter(e => e.enabled).reduce((s, e) => s + e.concurrency, 0),
    };
  }

  // Ask a server what it serves. Used when adding hardware and by the periodic health check.
  async probe(url) {
    const base = String(url).replace(/\/v1\/chat\/completions.*$/, '').replace(/\/+$/, '');
    const r = await fetch(base + '/v1/models', { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    return (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
  }
  async checkHealth() {
    for (const e of this.pool) {
      if (!e.enabled) continue;
      try { await this.probe(e.url); e.downUntil = 0; e.failStreak = 0; } catch { e.downUntil = Math.max(e.downUntil, Date.now() + 10000); }
    }
    this.pump();
  }

  // ---------- the queue ----------
  // job: { prio (0 = most urgent), tier ('mind' | 'wise'), messages, valid?(), onDone(text, err), maxTokens? }
  enqueue(job) {
    job.seq = this.seq++;
    this.queue.push(job);
    this.queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    this.pump();
  }

  free(e) { return e.enabled && e.downUntil <= Date.now() && e.inflight < e.concurrency; }
  pick(job) {
    const order = job.tier === 'wise' ? ['wise', 'any'] : ['mind', 'any'];
    for (const role of order) {
      const c = this.pool.filter(e => e.role === role && this.free(e)).sort((a, b) => a.inflight / a.concurrency - b.inflight / b.concurrency);
      if (c.length) return c[0];
    }
    // if nothing of an eligible role exists at all, any working server is better than starving the job forever
    if (!this.pool.some(e => e.enabled && order.includes(e.role))) return this.pool.filter(e => this.free(e))[0] || null;
    return null;
  }
  pump() {
    if (this.paused) return;
    for (let i = 0; i < this.queue.length;) {
      const job = this.queue[i];
      if (job.valid && !job.valid()) { this.queue.splice(i, 1); continue; }
      const e = this.pick(job);
      if (!e) { i++; continue; }
      this.queue.splice(i, 1);
      this.run(job, e);
    }
  }

  async run(job, e) {
    e.inflight++;
    const t0 = Date.now();
    try {
      const text = await this.call(e, job.messages, job.maxTokens);
      const ms = Date.now() - t0;
      this.stats.ok++; e.ok++; e.failStreak = 0;
      this.stats.avgMs = this.stats.avgMs ? this.stats.avgMs * 0.9 + ms * 0.1 : ms;
      e.avgMs = e.avgMs ? e.avgMs * 0.8 + ms * 0.2 : ms;
      this.times.push(Date.now());
      job.onDone(text, null);
    } catch (err) {
      this.stats.err++; e.err++;
      const msg = String(err && err.message || err);
      this.stats.lastError = msg; e.lastError = msg;
      if (!this.master.signal.aborted && ++e.failStreak >= 3) e.downUntil = Date.now() + 15000;   // rest a failing server briefly
      job.onDone(null, err);
    } finally {
      e.inflight--;
      this.pump();
    }
  }

  async call(e, messages, maxTokens) {
    const ac = new AbortController();
    const onMaster = () => ac.abort();
    this.master.signal.addEventListener('abort', onMaster, { once: true });
    const timer = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    try {
      const body = { messages, temperature: this.cfg.temperature, max_tokens: maxTokens || this.cfg.maxTokens, chat_template_kwargs: { enable_thinking: false } };
      if (e.model) body.model = e.model;
      const r = await fetch(e.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      return j.choices?.[0]?.message?.content ?? '';
    } finally {
      clearTimeout(timer);
      this.master.signal.removeEventListener('abort', onMaster);
    }
  }

  // Hard stop: drop everything queued and cancel everything in flight.
  abortAll() {
    this.queue.length = 0;
    this.master.abort();
  }
}

export function parseJSON(text) {
  if (!text) return null;
  let s = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { /* fall through */ }
  try { return JSON.parse(s.slice(a, b + 1).replace(/,\s*([}\]])/g, '$1')); } catch { return null; }
}
