/* custom.js - simulator page for a Panel builder panel (custom.html?id=...). Reuses the real firmware emulator,
   the Test lab and the Debug tab; the panel model and drawing are made from the builder config. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hms = t => { t = Math.floor(t); return [t / 3600 | 0, (t / 60 | 0) % 60, t % 60].map(x => String(x).padStart(2, '0')).join(':'); };
  const id = new URLSearchParams(location.search).get('id');
  const MAIN_NEED = ['StartMainTask', 'StartTaskSlave', 'SetOutput', 'GetDigInp', 'GetTemp', 'osDelay', 'sys', 'ModbusDATA'];
  let P = null, IMG = null, UIIMG = null, SIM = null, running = false, speed = 10, ratio = 0, DATA = null, REPORT = [], repBusy = false, SEL = null;
  const PANEL = { id: 'gen', page: 'custom.html', fwKey: 'gen_' + id + '_', need: MAIN_NEED, mainName: '' };
  globalThis.PANEL = PANEL;
  const FWDB = {
    open() { return new Promise((res, rej) => { try { const r = indexedDB.open('rs2_fw', 1); r.onupgradeneeded = () => r.result.createObjectStore('fw'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }); },
    async op(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('fw', mode), st = tx.objectStore('fw'), r = fn(st); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }); },
    get(k) { return this.op('readonly', st => st.get(PANEL.fwKey + k)).catch(() => null); },
    put(k, v) { return this.op('readwrite', st => st.put(v, PANEL.fwKey + k)).catch(() => null); },
    del(k) { return this.op('readwrite', st => st.delete(PANEL.fwKey + k)).catch(() => null); },
  };
  const fail = m => { $('#load').innerHTML = `<b>Could not open this panel</b><br>${esc(m)}<br><br><a href="newpanel.html">← Back to the Panel builder</a>`; };

  function newSim() {
    SIM = new P.Sim(IMG, {}, 1, UIIMG);
    SIM.ui.emulate_ui = !!UIIMG && $('#uiEmu').checked;
    if (globalThis.Lab) Lab.attach(SIM); if (globalThis.DBG) DBG.reset();
    WiringGen.build($('#dwg'), P, k => { SEL = k; });
    renderLive(true);
  }
  function show(tab) {
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    ['wiring', 'live', 'report', 'lab', 'debug', 'setup'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== tab));
    if (tab === 'report') renderReport(); if (tab === 'live') renderLive(true); if (tab === 'setup') renderSetup();
    if (tab === 'lab' && globalThis.Lab) Lab.onShow(); if (tab === 'debug' && globalThis.DBG) DBG.onShow();
  }
  /* ---------- loop ---------- */
  let last = performance.now(), lastRender = 0;
  function loop() {
    const now = performance.now(), real = (now - last) / 1000; last = now;
    if (running && SIM) {
      const t0 = SIM.t, budget = now + 28;
      try {
        const one = () => { if (globalThis.Lab) Lab.tick(SIM); SIM.step(0.25); if (globalThis.DBG && DBG.after(SIM)) { running = false; return false; } return running; };
        if (speed <= 0) { while (performance.now() < budget) if (!one()) break; }
        else { const target = t0 + speed * real; while (SIM.t < target && performance.now() < budget) if (!one()) break; }
      } catch (e) { running = false; $('#err').textContent = 'Simulation error: ' + e.message; }
      ratio = (SIM.t - t0) / Math.max(real, 1e-3);
    } else ratio = 0;
    if (now - lastRender > 250) { lastRender = now; header(); if (!$('#tab-wiring').classList.contains('hidden')) renderWiring(); else if (!$('#tab-live').classList.contains('hidden')) renderLive(false); else if (globalThis.DBG) DBG.refresh(); }
    setTimeout(loop, 16);
  }
  function header() {
    $('#clock').textContent = hms(SIM ? SIM.t : 0);
    const rb = $('#runbtn'); rb.textContent = running ? '⏸ Pause' : '▶ Run'; rb.className = 'hb ' + (running ? 'stop' : 'go');
    $('#ratio').textContent = running ? `${ratio.toFixed(0)}× real time` : 'paused';
  }
  /* ---------- wiring tab ---------- */
  function renderWiring() {
    const s = SIM; if (!s) return;
    WiringGen.update(s);
    const sc = P.SCEN[s.fw.scen] ?? ('scenario ' + s.fw.scen), is = s.fw.issue;
    $('#wScen').textContent = s.ctrl_on ? sc : 'Controller OFF'; $('#wScenCard').className = 'kpi ' + (s.ctrl_on ? 'ok' : 'bad');
    $('#wIss').textContent = is ? `${is} ${P.ISSUE[is] || ''}` : 'None'; $('#wIssCard').className = 'kpi ' + (is ? 'wr' : 'ok');
    $('#wInfo').textContent = `${s.src} · bus ${s.VL.toFixed(0)} V · ${s.Iph[0].toFixed(1)} A · UI power ${s.fw.pwr ? 'ON' : 'OFF'} · switch ${s.fw.sw ? 'Cooling' : 'Charging'}${s.fw.debug === false ? ' · no debug info: names unknown' : ''}`;
    const u = s.uiState ? s.uiState() : null;
    $('#lcdCard').classList.toggle('hidden', !u);
    if (u) $('#lcd').textContent = u.text.join('\n');
    const ev = s.events.slice(-60).reverse();
    $('#events').innerHTML = ev.map(e => `<div class="ev ${e.kind}"><span class="mono">${hms(e.t)}</span> ${esc(e.text)}</div>`).join('');
    const fl = s.activeFaults().filter(f => f.active);
    $('#wFaults').innerHTML = fl.length ? fl.map(f => `<div><span class="pill ${f.sev}">${f.sev}</span> ${esc(f.title)} <span class="mute">${esc(f.detail)}</span></div>`).join('') : '<span class="chip ok">No active fault</span>';
  }
  /* ---------- panels tab (controls) ---------- */
  const seg = (k, cur, opts) => `<span class="seg">${opts.map(([v, t]) => `<button class="${String(cur) === String(v) ? 'on' : ''}" data-set="${k}" data-v='${JSON.stringify(v)}'>${esc(t)}</button>`).join('')}</span>`;
  function renderLive(force) {
    const s = SIM; if (!s) return; const C = P.cfg, u = s.ui;
    if (!force && document.activeElement && $('#tab-live').contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    const rows = [];
    rows.push(`<div class="card"><h2>Supply</h2><table>
      <tr><td>Mains</td><td>${seg('ui.mains_on', u.mains_on, [[true, 'ON'], [false, 'OFF']])}</td></tr>
      <tr><td>Mains voltage <b>${u.mains_V} V</b></td><td><input type="range" min="0" max="280" step="5" value="${u.mains_V}" data-num="ui.mains_V"></td></tr>
      ${C.supply.phases === 3 ? `<tr><td>Phases R / Y / B</td><td>${[0, 1, 2].map(i => seg('ui.ph_on.' + i, u.ph_on[i], [[1, 'RYB'[i] + ' ON'], [0, 'OFF']])).join(' ')}</td></tr>` : ''}
      ${C.supply.battery ? `<tr><td>Battery (open circuit) <b>${u.li_V_ocv} V</b></td><td><input type="range" min="0" max="${Math.round(C.supply.battery_V * 1.25)}" step="0.5" value="${u.li_V_ocv}" data-num="ui.li_V_ocv"></td></tr>` : ''}
      <tr><td>12V terminal (V)</td><td><input class="num" value="${u.car_V}" data-num="ui.car_V"></td></tr>
      <tr><td>Ambient <b>${u.Ta} °C</b></td><td><input type="range" min="-10" max="55" step="1" value="${u.Ta}" data-num="ui.Ta"></td></tr>
      <tr><td>Main board switch SW1</td><td>${seg('ui.board_sw', u.board_sw, [[1, 'ON'], [0, 'OFF']])}</td></tr></table></div>`);
    rows.push(`<div class="card"><h2>UI board</h2><table>
      <tr><td>Power</td><td>${seg('ui.power', u.power, [[1, 'ON'], [0, 'OFF']])}</td></tr>
      <tr><td>Mode switch (reg 22)</td><td>${seg('ui.mode_switch', u.mode_switch, [[1, 'Cooling'], [0, 'Charging']])}</td></tr>
      ${Object.values(C.di).some(d => d.type === 'door') ? `<tr><td>Door</td><td>${seg('ui.door_open', u.door_open, [[false, 'Closed'], [true, 'Open']])}</td></tr>` : ''}
      ${s.uiEmu ? `<tr><td>Buttons</td><td>${[1, 2, 3, 4, 5].map(b => `<button class="btn sm gh" data-btn="${b}">B${b}</button>`).join(' ')}</td></tr>` : ''}</table></div>`);
    rows.push(`<div class="card"><h2>Digital inputs</h2><table><tr><th>Input</th><th>Now</th><th>Force</th></tr>${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => { const d = C.di[i], f = s.force_di[i];
      return `<tr><td>${esc(P.DI_NAME[i])}</td><td>${s.di[i] ? '<span class="chip ok">closed</span>' : '<span class="chip">open</span>'}</td><td>${seg('force_di.' + i, f, [[null, 'auto'], [true, 'closed'], [false, 'open']])}${['level', 'manual'].includes(d.type) ? ' ' + seg('man.' + i, s.man[i], [[true, 'switch closed'], [false, 'switch open']]) : ''}</td></tr>`; }).join('')}</table></div>`);
    rows.push(`<div class="card"><h2>Sensors</h2><table><tr><th>Sensor</th><th>Reading</th><th>Set by hand</th></tr>${[1, 2, 3, 4, 5].map(i => { const f = s.force_t[i], v = s.temps[i];
      return `<tr><td>${esc(P.T_NAME[i])}</td><td class="n">${v <= -900 ? 'FAIL' : v.toFixed(1) + ' °C'}</td><td>${seg('force_t.' + i, f === null ? null : f <= -900 ? -999 : 'v', [[null, 'model'], [-999, 'fail']])} <input type="range" min="-40" max="100" step="0.5" value="${f !== null && f > -900 ? f : Math.max(-40, Math.min(100, v > -900 ? v : 25))}" data-num="force_t.${i}"></td></tr>`; }).join('')}
      ${[1, 2, 3].map(i => `<tr><td>${esc(P.P_NAME[i])}</td><td class="n">${s.press[i] === null ? 'absent' : s.press[i].toFixed(1) + ' bar'}</td><td></td></tr>`).join('')}</table></div>`);
    rows.push(`<div class="card"><h2>Relays and loads</h2><table><tr><th>Relay</th><th>Load</th><th>State</th></tr>${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => { const k = Object.keys(s.I).find(x => x.startsWith(`R${i} `));
      return `<tr><td>R${i}</td><td>${esc(P.RELAY_LOAD[i])}</td><td>${s.relays[i - 1] ? `<span class="chip ok">ON</span> ${k ? s.I[k].toFixed(1) + ' A' : ''}` : '<span class="chip">OFF</span>'}</td></tr>`; }).join('')}</table></div>`);
    rows.push(`<div class="card"><h2>Inject faults</h2>${Object.entries(P.FAULT_INJ).map(([k, n]) => `<label class="chk"><input type="checkbox" data-fi="${k}"${s.finj[k] ? ' checked' : ''}> ${esc(n)}</label>`).join('')}</div>`);
    $('#liveBody').innerHTML = rows.join('');
  }
  function setPath(k, v) { const p = k.split('.'); let o = SIM; for (let i = 0; i < p.length - 1; i++) o = o[p[i]]; o[p[p.length - 1]] = v; }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-set]'); if (b && SIM) { let v = JSON.parse(b.dataset.v); if (b.dataset.set.startsWith('force_t.') && v === null) v = null; setPath(b.dataset.set, v); SIM.ev(`Set by hand: ${b.dataset.set} = ${v}`); renderLive(true); }
    const bt = e.target.closest('[data-btn]'); if (bt && SIM) SIM.pressButton(+bt.dataset.btn);
  });
  document.addEventListener('change', e => {
    const x = e.target; if (!SIM) return;
    if (x.dataset.fi) { SIM.finj[x.dataset.fi] = x.checked; SIM.ev(`${x.checked ? 'Fault injected' : 'Fault cleared'}: ${P.FAULT_INJ[x.dataset.fi]}`, x.checked ? 'warn' : 'info'); }
    if (x.dataset.num) { const v = +x.value; if (isFinite(v)) { setPath(x.dataset.num, v); renderLive(true); } }
    if (x.id === 'uiEmu') { newSim(); }
  });
  /* ---------- fault report ---------- */
  function renderReport() {
    $('#repBody').innerHTML = REPORT.length ? REPORT.map(r => `<tr style="vertical-align:top"><td><b>${esc(r.desc)}</b><div class="mute">${r.actions.map(a => hms(a[0]) + ' ' + esc(a[1])).join('<br>')}</div></td>
      <td class="mute">${r.scenarios.map(a => hms(a[0]) + ' ' + esc(a[1])).join('<br>')}<br>Issues: ${r.issues.map(a => esc(a[1])).join(', ')}</td>
      <td>${r.faults.length ? r.faults.map(f => `<div><span class="pill ${f.sev}">${f.sev}</span> <b>${esc(f.title)}</b> <span class="mute">${esc(f.detail)} (at ${hms(f.first)})</span>${f.fix ? `<div class="mute">Fix: ${esc(f.fix)}</div>` : ''}</div>`).join('') : '<span class="chip ok">No fault</span>'}</td>
      <td class="mute">Comp starts ${r.stats.comp_starts}<br>Boots ${r.stats.ctrl_boots}<br>Bus min ${r.stats.VL_min} V<br>I max ${r.stats.I_max} A<br>Discharge max ${r.stats.T5_max} °C<br>Space at end ${r.stats.T1_end} °C</td></tr>`).join('') : '<tr><td colspan="4" class="mute">Press "Run all conditions". Each one runs the real firmware in a fresh simulation.</td></tr>';
  }
  $('#repRun').onclick = () => {
    if (repBusy) return; repBusy = true; REPORT = []; let i = 0, run = null;
    const list = Scen.SCENARIOS.concat(globalThis.Lab ? Lab.myScenarios() : []);
    const tick = () => {
      try {
        if (!run) run = new Scen.ScenarioRun(IMG, {}, list[i]);
        const end = performance.now() + 40; let f = 0; while (!run.done && performance.now() < end) f = run.advance(20);
        $('#repBar').style.width = ((i + f) / list.length * 100) + '%'; $('#repState').textContent = `${i + 1}/${list.length}: ${list[i][1]}`;
        if (run.done) { REPORT.push(run.result()); run = null; i++; renderReport(); }
      } catch (e) { repBusy = false; $('#repState').textContent = 'Error: ' + e.message; return; }
      if (i < list.length) setTimeout(tick, 0); else { repBusy = false; $('#repState').textContent = `Done: ${list.length} conditions`; }
    };
    tick();
  };
  $('#repCopy').onclick = async () => {
    const t = `RC Panel Simulator: ${P.cfg.name} (custom panel), firmware ${IMG.name}\n` + REPORT.map(r => `\n${r.desc}\n  Firmware: ${r.scenarios.map(a => a[1]).join(' → ')}\n  ${r.faults.length ? r.faults.map(f => `${f.sev} ${f.title}: ${f.detail}`).join('\n  ') : 'No fault'}`).join('\n');
    try { await navigator.clipboard.writeText(t); $('#repState').textContent = 'Report copied'; } catch (e) { $('#repState').textContent = 'Copy blocked by the browser'; }
  };
  /* ---------- setup tab ---------- */
  function renderSetup() {
    const C = P.cfg, S = C.supply, tr = (a, b) => `<tr><td>${esc(a)}</td><td>${b}</td></tr>`;
    $('#setupBody').innerHTML = `<div class="card"><h2>${esc(C.name)}</h2><p class="mute">${esc(C.desc || '')}</p>
      <table>${tr('Supply', `${S.phases}-phase ${S.V} V${S.inverter ? ` · inverter ${S.inv_kVA} kVA (surge ×${S.inv_surge})` : ''}${S.battery ? ` · battery ${S.battery_V} V${S.battery_sense ? ' on 72V terminal' : ''}` : ''}`)}
      ${tr('Main firmware', esc(IMG.name) + (IMG.vars && IMG.vars.sys ? ' · debug info ✓' : ' · <span class="chip wr">no debug info</span>'))}${tr('UI firmware', UIIMG ? esc(UIIMG.name) : '<span class="mute">not given (the main board gets power ON and the mode switch directly)</span>')}
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => tr('R' + i, esc(P.RELAY_LOAD[i]))).join('')}${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => tr('DI' + i, esc(C.di[i].type === 'none' ? 'free' : C.di[i].name + (C.di[i].invert ? ' (reversed)' : '')))).join('')}
      ${[1, 2, 3, 4, 5].map(i => tr('T' + i, esc(P.T_NAME[i]))).join('')}${[1, 2, 3].map(i => tr('A/' + (i - 1), esc(P.P_NAME[i]))).join('')}</table>
      <div class="row"><a class="btn" href="newpanel.html">Edit in the Panel builder</a></div>
      <p class="mute">This is a generic model: the firmware logic is the real one, temperatures and pressures are approximate (one cooled space, R404A-like pressures, compressor stalls if restarted against high pressure).</p></div>`;
  }
  /* ---------- boot ---------- */
  async function boot() {
    try {
      if (!id) return fail('No panel chosen. Open it from the Panel builder.');
      if (globalThis.SB && SB.client) await SB.ready;
      $('#loadmsg').textContent = 'panel settings';
      DATA = await PanelStore.get(id); if (!DATA) return fail('Panel not found (deleted, or saved in another browser).');
      P = PlantGen.build(DATA.cfg); globalThis.Plant = P; globalThis.Scen = ScenGen.build(P);
      $('#loadmsg').textContent = 'main board firmware';
      const mb = await PanelStore.getElf(DATA.fw && DATA.fw.main); if (!mb) return fail('This panel has no main board firmware yet.');
      IMG = FwEmu.parseElf(mb, MAIN_NEED); IMG.name = DATA.fw.main.name.replace(/\.elf$/i, ''); PANEL.mainName = IMG.name;
      if (DATA.fw.ui) { $('#loadmsg').textContent = 'UI board firmware'; try { UIIMG = UiEmuMod ? FwEmu.parseElf(await PanelStore.getElf(DATA.fw.ui), UiEmuMod.UI_NEEDED) : null; if (UIIMG) UIIMG.name = DATA.fw.ui.name.replace(/\.elf$/i, ''); } catch (e) { UIIMG = null; $('#err').textContent = 'UI firmware not used: ' + e.message; } }
      document.title = `RC Panel Simulator · ${P.cfg.name}`; $('#title').textContent = `RC Panel Simulator · ${P.cfg.name}`; $('#fwname').textContent = IMG.name + (UIIMG ? ' + ' + UIIMG.name : '');
      $('#uiEmu').checked = !!UIIMG; $('#uiEmu').disabled = !UIIMG;
      globalThis.APP = { get IMG() { return IMG; }, get DEFIMG() { return IMG; }, get COMP() { return {}; }, get SIM() { return SIM; },
        get running() { return running; }, set running(v) { running = !!v; header(); }, newSim, show, FWDB, PANEL, BMC: false, esc, hms };
      for (const src of ['lab.js', 'debug.js']) await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error(src + ' not loaded')); document.body.appendChild(sc); });
      newSim(); $('#load').classList.add('hidden'); $('#app').classList.remove('hidden');
      await Lab.init(); DBG.init(); show('wiring'); renderReport(); loop();
    } catch (e) { fail(e.message || String(e)); }
  }
  document.querySelectorAll('#nav button').forEach(b => b.onclick = () => show(b.dataset.tab));
  $('#runbtn').onclick = () => { running = !running; header(); };
  $('#speed').onchange = e => speed = +e.target.value;
  $('#stepbtn').onclick = () => { for (let i = 0; i < 4; i++) { if (globalThis.Lab) Lab.tick(SIM); SIM.step(0.25); if (globalThis.DBG) DBG.after(SIM); } header(); renderWiring(); };
  $('#resetbtn').onclick = () => newSim();
  $('#brkbtn').onclick = () => { SIM.resetBreakers(); };
  boot();
})();
