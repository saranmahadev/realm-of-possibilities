// The Compute tab: the realm's hardware. Add model servers, decide who does which kind of thinking,
// turn the dials. Scarcity here is what shapes the society, so this is the God's most direct lever.
export function initCompute({ S, $, esc, send }) {
  const el = $('tab-compute');
  let sig = '';
  const C = () => (S.status && S.status.compute) || { endpoints: [], slots: 0, perMinute: 0, maxTokens: 260, temperature: 0.85 };
  const signature = () => { const c = C(); return JSON.stringify([S.outside && [S.outside.enabled, S.outside.wikipedia, S.outside.allow, S.outside.log.length], c.endpoints.map(e => [e.id, e.name, e.url, e.model, e.concurrency, e.role, e.enabled]), c.maxTokens, c.temperature, S.status && S.status.popCap]); };

  function render() {
    const c = C(), st = S.status || {}, keep = el.scrollTop;
    sig = signature();
    el.innerHTML = `
      <div class="sec"><h3>Hardware that powers the minds</h3>
        <div class="pmeta" style="margin-bottom:6px">Every thought, ruling and vote is a request to one of these model servers. More servers or more parallel slots means more people can think at once; less means the realm slows and waits.</div>
        ${c.endpoints.map(e => `<div class="card" data-eid="${e.id}">
          <div><span class="dot" data-live="up${e.id}" style="display:inline-block;background:${!e.enabled ? '#666' : e.up ? 'var(--ok)' : 'var(--bad)'};margin-right:6px"></span><b>${esc(e.name)}</b>
            <span class="pmeta">· ${esc(e.model || 'default model')}</span>
            <button data-remove="${e.id}" style="float:right;padding:1px 8px;font-size:11px" title="Remove this server from the realm">Remove</button></div>
          <div class="pmeta" style="word-break:break-all">${esc(e.url)}</div>
          <div class="row" style="display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap">
            <label class="pmeta">slots <button data-slots="${e.id}" data-d="-1" style="padding:0 7px">−</button> <b>${e.concurrency}</b> <button data-slots="${e.id}" data-d="1" style="padding:0 7px">+</button></label>
            <label class="pmeta">does <select data-role="${e.id}"><option value="any"${e.role === 'any' ? ' selected' : ''}>everything</option><option value="mind"${e.role === 'mind' ? ' selected' : ''}>everyday thinking only</option><option value="wise"${e.role === 'wise' ? ' selected' : ''}>big decisions only</option></select></label>
            <label class="pmeta"><input type="checkbox" data-enable="${e.id}"${e.enabled ? ' checked' : ''}> on</label></div>
          <div class="pmeta" data-live="stat${e.id}"></div></div>`).join('')}
      </div>
      <div class="sec"><h3>Add hardware</h3>
        <div class="pmeta" style="margin-bottom:6px">Start another llama.cpp (or any OpenAI-compatible) server, on this machine or another, then paste its address. It is checked before it is added.</div>
        <input id="cName" placeholder="name (optional)" style="width:100%;margin-bottom:4px">
        <input id="cUrl" placeholder="http://127.0.0.1:8093/v1/chat/completions" style="width:100%;margin-bottom:4px">
        <input id="cModel" placeholder="model name (blank = detect)" style="width:100%;margin-bottom:4px">
        <div style="display:flex;gap:6px;align-items:center"><label class="pmeta">slots <input id="cSlots" type="number" min="1" max="16" value="1" style="width:56px"></label>
          <select id="cRole"><option value="any">everything</option><option value="mind">everyday thinking</option><option value="wise">big decisions</option></select>
          <button id="cAdd">Add server</button></div></div>
      <div class="sec"><h3>Dials</h3>
        <label class="pmeta">Most people alive at once: <b id="vPop">${st.popCap ?? ''}</b></label><input id="dPop" type="range" min="4" max="80" value="${st.popCap ?? 24}" style="width:100%">
        <label class="pmeta">Longest thought (tokens): <b id="vTok">${c.maxTokens}</b></label><input id="dTok" type="range" min="80" max="900" step="20" value="${c.maxTokens}" style="width:100%">
        <label class="pmeta">Imagination (temperature): <b id="vTmp">${c.temperature}</b></label><input id="dTmp" type="range" min="0.1" max="1.5" step="0.05" value="${c.temperature}" style="width:100%"></div>
      <div class="sec"><h3>The outside world</h3>
        <div class="pmeta" style="margin-bottom:6px">Closed by default. When open, people may study "old books that drifted to the island": the harness (never the people) fetches Wikipedia, plus any sites you list, and hands back plain text. It changes what they can learn, so it changes the experiment. Every lookup is logged below.</div>
        <label><input type="checkbox" id="oOn"${S.outside && S.outside.enabled ? ' checked' : ''}> <b>Open the outside world</b></label><br>
        <label class="pmeta"><input type="checkbox" id="oWiki"${!S.outside || S.outside.wikipedia ? ' checked' : ''}> Wikipedia</label>
        <div class="pmeta" style="margin-top:4px">Other allowed sites (one per line, https only):</div>
        <textarea id="oAllow" rows="3" placeholder="example.org">${esc(((S.outside && S.outside.allow) || []).join('\n'))}</textarea>
        <button id="oSave" style="margin-top:4px">Apply</button>
        <div style="margin-top:6px">${((S.outside && S.outside.log) || []).slice().reverse().map(l => `<div class="pmeta">${l.ok ? '✓' : '✗'} <b>${esc(l.by)}</b>: “${esc(l.query)}” → ${esc(l.source)} ${esc(l.note || '')}</div>`).join('') || '<span class="pmeta">No lookups yet.</span>'}</div></div>
      <div class="sec"><h3>Right now</h3><div class="pmeta" data-live="summary"></div></div>`;
    el.scrollTop = keep; live();
  }

  // numbers that change every tick are updated in place so that typing in the form is never disturbed
  function live() {
    const c = C(), st = S.status || {};
    for (const e of c.endpoints) {
      const dot = el.querySelector(`[data-live="up${e.id}"]`); if (dot) dot.style.background = !e.enabled ? '#666' : e.up ? 'var(--ok)' : 'var(--bad)';
      const s = el.querySelector(`[data-live="stat${e.id}"]`);
      if (s) s.textContent = `${e.inflight}/${e.concurrency} busy · ${e.avgMs} ms avg · ${e.ok} done · ${e.err} failed${!e.up && e.enabled ? ' · RESTING after errors' : ''}${e.lastError ? ' · last: ' + e.lastError : ''}`;
    }
    const sum = el.querySelector('[data-live="summary"]');
    if (sum) {
      const l = st.llm || {}, alive = S.snap ? S.snap.pop : 0;
      sum.innerHTML = `${c.slots} parallel slots · ${c.perMinute} model calls in the last minute · ${l.queue || 0} waiting in line · ${alive} people alive.<br>${st.waiting ? '<b style="color:var(--accent)">The world is pausing to let the minds catch up.</b>' : (l.queue || 0) > 0 ? 'Some people are waiting for a mind to think for them.' : 'The minds are keeping up.'}`;
    }
  }

  const slider = (id, label, fmt, cmd) => {
    el.addEventListener('input', e => { if (e.target.id === id) $(label).textContent = fmt(e.target.value); });
    el.addEventListener('change', e => { if (e.target.id === id) send('dial', { [cmd]: +e.target.value }); });
  };
  slider('dPop', 'vPop', v => v, 'popCap'); slider('dTok', 'vTok', v => v, 'maxTokens'); slider('dTmp', 'vTmp', v => (+v).toFixed(2), 'temperature');

  el.addEventListener('click', e => {
    const t = e.target;
    if (t.id === 'cAdd') {
      const url = $('cUrl').value.trim(); if (!url) return;
      send('compute_add', { name: $('cName').value, url, model: $('cModel').value, concurrency: +$('cSlots').value || 1, role: $('cRole').value });
      $('cUrl').value = ''; $('cName').value = ''; $('cModel').value = '';
    }
    if (t.id === 'oSave') send('net_set', { enabled: $('oOn').checked, wikipedia: $('oWiki').checked, allow: $('oAllow').value.split(/\s+/).filter(Boolean) });
    if (t.dataset.remove && confirm('Remove this model server from the realm?')) send('compute_remove', +t.dataset.remove);
    if (t.dataset.slots) { const e2 = C().endpoints.find(x => x.id === +t.dataset.slots); if (e2) send('compute_set', { id: e2.id, concurrency: e2.concurrency + +t.dataset.d }); }
  });
  el.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.role) send('compute_set', { id: +t.dataset.role, role: t.value });
    if (t.dataset.enable) send('compute_set', { id: +t.dataset.enable, enabled: t.checked });
  });

  // called on every tick message
  function tick() {
    if (S.tabNow !== 'compute') return;
    if (signature() !== sig) render(); else live();
  }
  return { render, tick };
}
