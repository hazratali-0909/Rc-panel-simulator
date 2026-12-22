/* wiring_gen.js - wiring drawing made from a Panel builder config: supply chain on the left, RC main board in the middle,
   DI switches and sensors above it, relay loads below it. Live states are updated by WiringGen.update(sim). */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cut = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  let P = null, svg = null, onSel = null;
  const W = 1240, BX = 230, BY = 250, BW = 990, BH = 110;           // board rectangle
  const diX = i => BX + 20 + (i - 1) * 50, anX = i => BX + 560 + (i - 1) * 52, rX = i => BX + 30 + (i - 1) * 106;
  function box(id, x, y, w, h, title, sub) {
    return `<g class="wg" id="g_${id}" data-sel="${id}"><title>${esc(title)}${sub ? ' · ' + esc(sub) : ''}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>
      <text class="wt" x="${x + w / 2}" y="${y + 17}" text-anchor="middle">${esc(cut(title, Math.floor(w / 7)))}</text>
      <text class="ws" x="${x + w / 2}" y="${y + 32}" text-anchor="middle">${esc(cut(sub, Math.floor(w / 6.2)))}</text>
      <text class="wv" id="v_${id}" x="${x + w / 2}" y="${y + h + 14}" text-anchor="middle"></text></g>`;
  }
  const term = (id, x, y, lbl, kind) => `<g><rect class="term ${kind}" id="t_${id}" x="${x}" y="${y}" width="44" height="24" rx="3"/><text class="tt" x="${x + 22}" y="${y + 16}" text-anchor="middle">${lbl}</text></g>`;
  const wire = (id, x1, y1, x2, y2) => `<polyline class="wire" id="w_${id}" fill="none" points="${x1},${y1} ${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}"/>`;
  function build(el, plant, sel) {
    P = plant; svg = el; onSel = sel; const C = P.cfg, S = C.supply; let s = '';
    s += `<text class="sec" x="20" y="22">SUPPLY</text><text class="sec" x="${BX}" y="22">DIGITAL INPUTS</text><text class="sec" x="${BX + 560}" y="22">SENSORS</text><text class="sec" x="20" y="${BY + BH + 110}">RELAY OUTPUTS →</text>`;
    /* supply chain */
    s += box('mains', 20, 60, 160, 44, `Mains ${S.phases === 3 ? '3-phase' : '1-phase'}`, S.phases === 3 ? '400 V · R Y B N' : '230 V · L N');
    let y = 140;
    if (S.inverter) { s += box('inv', 20, y, 160, 44, 'Inverter / UPS', `${S.inv_kVA} kVA`); y += 80; }
    if (S.battery) { s += box('batt', 20, y, 160, 44, 'Battery', `${S.battery_V} V${S.battery_sense ? ' · to 72V terminal' : ''}`); y += 80; }
    s += box('bus', 20, y, 160, 44, 'Load bus', 'to relays and loads'); y += 80;
    s += box('hlk', 20, y, 160, 44, 'AC-DC 12 V', 'HLK-40M12 → board V+');
    const yb = Math.min(y + 22, BY + BH - 12);
    s = `<line class="wire" id="w_supply" x1="100" y1="104" x2="100" y2="${y}"/><polyline class="wire" id="w_v12" fill="none" points="180,${y + 22} 205,${y + 22} 205,${yb} ${BX},${yb}"/>` + s;
    /* board */
    s += `<rect class="board" x="${BX}" y="${BY}" width="${BW}" height="${BH}" rx="10"/><text class="bt" x="${BX + BW / 2}" y="${BY + 62}" text-anchor="middle" id="boardTxt">RC main board</text><text class="ws" x="${BX + BW / 2}" y="${BY + 82}" text-anchor="middle" id="boardSub"></text>`;
    for (let i = 1; i <= 10; i++) {
      const d = C.di[i], x = diX(i); s += term('di' + i, x, BY - 12, 'DI' + i, 'dig');
      if (d.type !== 'none') { const bx = x + 22 - 48, by = i % 2 ? 60 : 140; s += wire('di' + i, x + 22, by + 44, x + 22, BY - 12) + box('di' + i, bx, by, 96, 44, d.name, `DI${i}${d.invert ? ' · reversed' : ''}`); }
    }
    for (let i = 1; i <= 5; i++) {
      const t = C.temps[i], x = anX(i); s += term('t' + i, x, BY - 12, 'T' + i, 'ana');
      if (t.loc !== 'none') { const bx = x + 22 - 48, by = i % 2 ? 60 : 140; s += wire('t' + i, x + 22, by + 44, x + 22, BY - 12) + box('t' + i, bx, by, 96, 44, t.name, 'T' + i); }
    }
    for (let i = 1; i <= 3; i++) {
      const p = C.press[i], x = anX(5 + i); s += term('p' + i, x, BY - 12, 'A/' + (i - 1), 'ana');
      if (p.loc !== 'none') { const bx = x + 22 - 48, by = i % 2 ? 140 : 60; s += wire('p' + i, x + 22, by + 44, x + 22, BY - 12) + box('p' + i, bx, by, 96, 44, p.name, `A/${i - 1} · 4-20 mA`); }
    }
    for (let i = 1; i <= 9; i++) {
      const r = C.relays[i], x = rX(i); s += term('r' + i, x, BY + BH - 12, i === 9 ? 'CO' : 'R' + i, 'rel');
      if (r.type !== 'none') { const by = BY + BH + 60 + (i % 2 ? 0 : 70); s += wire('r' + i, x + 22, BY + BH + 12, x + 22, by) + box('r' + i, x + 22 - 50, by, 100, 44, r.name, r.type === 'compressor' ? `${r.kw} kW · ${r.ph}-phase` : `R${i}`); }
    }
    const H = BY + BH + 60 + 70 + 70;
    el.setAttribute('viewBox', `0 0 ${W} ${H}`); el.innerHTML = s;
    el.onclick = e => { const g = e.target.closest('[data-sel]'); if (g && onSel) onSel(g.dataset.sel); };
  }
  function st(id, cls, val) {
    const g = svg.querySelector('#g_' + id); if (!g) return;
    g.setAttribute('class', 'wg ' + (cls || '')); const v = svg.querySelector('#v_' + id); if (v && v.textContent !== val) v.textContent = val;
  }
  const W_ = (id, on, cls) => { const w = svg.querySelector('#w_' + id); if (w) w.setAttribute('class', 'wire' + (on ? ' ' + (cls || 'live') : '')); };
  function update(s) {
    if (!svg || !P) return; const C = P.cfg, S = C.supply, f = s.finj;
    const mainsOn = s.src.startsWith('mains');
    st('mains', s.ui.mains_on ? (mainsOn ? 'on' : 'warn') : 'bad', s.ui.mains_on ? (S.phases === 3 ? (s.mainsPh || []).map(v => v.toFixed(0)).join(' / ') + ' V' : s.ui.mains_V.toFixed(0) + ' V') : 'OFF');
    if (S.inverter) st('inv', f.inverter_fail || s.t < s.inv_trip_until ? 'bad' : s.src.startsWith('inverter') ? 'on' : '', f.inverter_fail ? 'FAILED' : s.t < s.inv_trip_until ? 'TRIPPED' : s.src.startsWith('inverter') ? 'on battery' : 'standby');
    if (S.battery) st('batt', s.li_V > 0 ? '' : 'warn', `${(S.battery_sense ? s.li_V : s.ui.li_V_ocv).toFixed(1)} V`);
    st('bus', s.VL > 150 ? 'on' : 'bad', `${s.VL.toFixed(0)} V · ${s.Iph[0].toFixed(1)} A`);
    st('hlk', s.conv_ok ? 'on' : 'bad', s.conv_ok ? '12 V' : 'no output');
    W_('supply', s.VL > 150, 'live'); W_('v12', s.conv_ok, 'dc');
    const sb = svg.querySelector('#boardSub'); if (sb) sb.textContent = s.ctrl_on ? `firmware running · ${P.SCEN[s.fw.scen] ?? 'scenario ' + s.fw.scen} · issue ${s.fw.issue}${P.ISSUE[s.fw.issue] && s.fw.issue ? ' ' + P.ISSUE[s.fw.issue] : ''}` : 'controller OFF (no 12 V or SW1 off)';
    const b = svg.querySelector('.board'); if (b) b.setAttribute('class', 'board' + (s.ctrl_on ? ' run' : ''));
    for (let i = 1; i <= 10; i++) {
      const v = !!s.di[i], t = svg.querySelector('#t_di' + i); if (t) t.setAttribute('class', 'term dig' + (v ? ' hi' : ''));
      if (C.di[i].type !== 'none') { st('di' + i, s.force_di[i] !== null ? 'warn' : v ? 'on' : '', (v ? 'closed' : 'OPEN') + (s.force_di[i] !== null ? ' (forced)' : '')); W_('di' + i, v, 'sig'); }
    }
    for (let i = 1; i <= 5; i++) if (C.temps[i].loc !== 'none') { const v = s.temps[i]; st('t' + i, v <= -900 ? 'bad' : s.force_t[i] !== null ? 'warn' : '', v <= -900 ? 'FAIL' : v.toFixed(1) + ' °C'); W_('t' + i, true, 'sig'); }
    for (let i = 1; i <= 3; i++) if (C.press[i].loc !== 'none') { const v = s.press[i]; st('p' + i, v === null ? 'bad' : '', v === null ? 'absent' : v.toFixed(1) + ' bar'); W_('p' + i, v !== null, 'sig'); }
    for (let i = 1; i <= 9; i++) {
      const on = s.relays[i - 1], t = svg.querySelector('#t_r' + i); if (t) t.setAttribute('class', 'term rel' + (on ? ' hi' : ''));
      const r = C.relays[i]; if (r.type === 'none') continue;
      const key = Object.keys(s.I).find(k => k.startsWith(`R${i} `)), A = key ? s.I[key] : 0;
      let cls = on ? 'on' : '', txt = on ? `ON · ${A.toFixed(1)} A` : 'OFF';
      if (f['load' + i]) { cls = 'bad'; txt = 'FAILED'; }
      if (r.type === 'compressor') { const c = s.cp[r.comp]; if (c && s.t < c.ol_until) { cls = 'bad'; txt = `overload · ${Math.ceil(c.ol_until - s.t)} s`; } else if (c && c.locked) { cls = 'bad'; txt = 'STALLED'; } else if (on && c && !c.run) { cls = 'warn'; txt = 'relay ON · not running'; } }
      st('r' + i, cls, txt); W_('r' + i, on && s.VL > 150, 'out');
    }
  }
  globalThis.WiringGen = { build, update };
})();
