// Angels and the Council: glowing orbs over the island, the Council tab, active world changes, and feed lines.
export function initAngels({ THREE, scene, S, $, esc, send, textSprite }) {
  const group = new THREE.Group(); scene.add(group);
  const orbs = new Map();

  function updateOrbs(list) {
    const seen = new Set();
    list.forEach((a, i) => {
      seen.add(a.id);
      let o = orbs.get(a.id);
      if (!o) {
        const g = new THREE.Group();
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 12), new THREE.MeshBasicMaterial({ color: a.color }));
        const halo = new THREE.Mesh(new THREE.SphereGeometry(1.1, 16, 12), new THREE.MeshBasicMaterial({ color: a.color, transparent: true, opacity: 0.22, depthWrite: false }));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 6, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
        ring.rotation.x = Math.PI / 2;
        const label = textSprite(`✦ ${a.name}`, { w: 256, h: 56, scaleX: 3, bg: 'rgba(30,24,50,.78)', fg: '#ffe9a8' });
        label.position.y = 1.9;
        g.add(core, halo, ring, label); group.add(g);
        o = { g, ring, phase: Math.random() * 6.28 };
        orbs.set(a.id, o);
      }
      o.index = i; o.count = list.length;
    });
    for (const [id, o] of orbs) if (!seen.has(id)) { group.remove(o.g); orbs.delete(id); }
  }

  function animate(now) {
    const w = S.world; if (!w) return;
    const cx = w.sx / 2, cz = w.sz / 2, t = now / 1000;
    for (const o of orbs.values()) {
      const ang = t * 0.12 + (o.index / Math.max(1, o.count)) * Math.PI * 2;
      o.g.position.set(cx + Math.cos(ang) * 13, 17 + Math.sin(t * 0.7 + o.phase) * 0.9, cz + Math.sin(ang) * 13);
      o.ring.rotation.z = t * 1.5;
    }
  }

  const HARM = (stat, mult) => (stat === 'regrow' || stat === 'health_regen' ? mult < 1 : mult > 1);
  function renderEffects() {
    const fx = (S.council.effects || []);
    $('effects').innerHTML = fx.map(e => `<span class="chip ${HARM(e.stat, e.mult) ? 'dead' : 'run'}" title="${esc(e.note || '')} (motion #${e.motion}, by ${esc(e.by)})">${esc(e.stat.replace('_', ' '))} ×${e.mult} · ${e.daysLeft}d</span>`).join(' ');
  }

  const names = (m, yes) => Object.entries(m.votes).filter(([, v]) => v === yes).map(([id]) => (S.council.angels.find(a => a.id === +id) || {}).name || '(gone)').join(', ') || '—';
  function render() {
    const C = S.council, el = $('tab-angels');
    const keep = el.scrollTop;
    el.innerHTML = `
      <div class="sec"><h3>Council of Angels · ${C.angels.length} of ${C.seats} seats</h3>
        ${C.angels.map(a => `<div class="card"><div><span class="dot" style="display:inline-block;background:${a.color};margin-right:6px"></span><b>✦ ${esc(a.name)}</b> <span class="pmeta">seat ${a.seat} · was generation ${a.former.gen}${a.former.cause ? ', died of ' + esc(a.former.cause) : ''}${a.former.role ? ', ' + esc(a.former.role) : ''}</span>
          <button data-expel="${a.id}" style="float:right;padding:1px 8px;font-size:11px" title="Expel forever">Expel</button></div>
          <div class="quote">“${esc(a.mandate)}”</div>
          ${a.lastIntent ? `<div class="pmeta">last wished for: ${esc(a.lastIntent)}</div>` : ''}<div class="pmeta">${a.motions} motion${a.motions === 1 ? '' : 's'} proposed</div></div>`).join('') || '<span class="pmeta">No Angels yet. An adult who dies may choose to become one.</span>'}
        ${C.expelled.length ? `<div class="pmeta" style="margin-top:6px">Expelled and erased: ${C.expelled.map(x => esc(x.name) + ' (by ' + esc(x.how) + ')').join(', ')}</div>` : ''}</div>
      <div class="sec"><h3>Changes in force</h3>${C.effects.map(e => `<div class="card"><b>${esc(e.stat.replace('_', ' '))} ×${e.mult}</b> <span class="pmeta">· ${e.daysLeft} days left · motion #${e.motion} by ${esc(e.by)}</span><div class="pmeta">${esc(e.note || '')}</div></div>`).join('') || '<span class="pmeta">The world is unchanged.</span>'}</div>
      <div class="sec"><h3>Motions before the Council</h3>${C.motions.slice().reverse().map(m => `<div class="card"><b>#${m.id} ${m.kind === 'expel' ? 'EXPEL ' + esc(m.targetName) : 'CHANGE'}</b> by ${esc(m.byName)} <span class="pill">${esc(m.status)}</span>
          <div>${esc(m.intent || m.reason || '')}</div>${m.kind === 'change' ? `<div class="pmeta">${esc(JSON.stringify(m.ops))}</div>` : ''}
          <div class="pmeta">yes: ${esc(names(m, true))} · no: ${esc(names(m, false))}${m.result ? ' · result: ' + esc(m.result) : ''}</div></div>`).join('') || '<span class="pmeta">none yet</span>'}</div>`;
    el.scrollTop = keep;
  }
  $('tab-angels').addEventListener('click', e => {
    const b = e.target.closest('button[data-expel]'); if (!b) return;
    const a = S.council.angels.find(x => x.id === +b.dataset.expel);
    if (a && confirm(`Expel ${a.name} forever? Their profile is erased and they can never return.`)) send('god_expel', a.id);
  });

  function eventHTML(e, t) {
    switch (e.type) {
      case 'ascend': return `<div class="ev god">${t}✦ <b>${esc(e.name)}</b> has died and become an Angel: “${esc(e.mandate)}”</div>`;
      case 'motion': return `<div class="ev declare">${t}<b>${esc(e.by)}</b> brings motion #${e.id} to the Council: ${esc(e.intent)}</div>`;
      case 'council_vote': return `<div class="ev" style="color:var(--dim)">${t}<b>${esc(e.by)}</b> votes ${e.support ? 'yes' : 'no'} on #${e.id}.</div>`;
      case 'council_say': return `<div class="ev god">${t}<b>${esc(e.name)}</b> (to the Council): “${esc(e.text)}”</div>`;
      case 'expel': return `<div class="ev death">${t}✦ <b>${esc(e.name)}</b> was expelled by ${esc(e.how)} and erased forever.</div>`;
      case 'world_change': return `<div class="ev death">${t}The world changed (motion #${e.motion}, by ${esc(e.by)}): ${esc(e.applied)}</div>`;
      case 'angel_thought': return `<div class="ev thought">${t}✦ <b>${esc(e.name)}</b> (${esc(e.action)}): ${esc(e.text)}</div>`;
      default: return '';
    }
  }
  return { updateOrbs, animate, render, renderEffects, eventHTML };
}
