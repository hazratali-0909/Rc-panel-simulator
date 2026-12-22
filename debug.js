/* debug.js - Debug tab: live firmware variables (sys struct, Modbus registers, other globals) read from the emulated
   MCU memory, like ST-Link + CubeIDE but without hardware. Addresses come from the .elf debug info (dwarf.js). */
(function () {
  'use strict';
  const A = globalThis.APP, $ = s => document.querySelector(s), esc = A.esc, hms = A.hms, P = Plant, BMC = A.BMC;
  const KEY = 'rs2_dbg_' + A.PANEL.id;
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
  let cfg = Object.assign({ watch: ['sys.Issue', 'sys.Scenario'], brk: [], bIssue: false, bScen: false, bRelay: false, q: '' }, ls.get(KEY, {}));
  const save = () => ls.set(KEY, cfg);
  /* Modbus registers: meaning found by matching values against sys fields while the firmware runs (×10 = one decimal) */
  const MB = { 0: 'UI power ON/OFF', 1: 'SP1 ×10', 2: 'DP1 ×10', 4: 'SP2 ×10', 5: 'DP2 ×10', 10: 'SP4 ×10', 11: 'DP4 ×10', 7: 'SP3 ×10', 8: 'DP3 ×10', 13: 'SP5 ×10', 14: 'DP5 ×10', 16: 'DCVal1 ×10', 17: 'DCVal2 ×10', 18: 'TM1 ×10', 19: 'DT2 ×10', 20: 'DT4 ×10', 21: 'DT5 ×10', 22: 'Mode switch (1 cooling)', 24: 'T1 ×10', 25: 'T2 ×10', 26: 'T3 ×10', 29: '12 V ×10', 37: 'Issue' };
  if (BMC) Object.assign(MB, { 36: 'DCoolMin ×10' }); else Object.assign(MB, { 27: 'T4 ×10', 28: 'T5 ×10', 30: '72 V ×10', 31: 'P1 ×10', 32: 'P2 ×10' });
  const SETP = /^sys\.(SP|DP|Hys|LP|TP|DT|TM|DCVal|DCoolMin)/, INP = /^sys\.(DigInp|DCInp|Temp|DigTemp|Pressure|PressureStatus)\[/;
  const NAMES = { 'sys.Scenario': P.SCEN, 'sys.CurrScenario': P.SCEN, 'sys.Issue': P.ISSUE, 'sys.oldScenario': P.SCEN };
  let emu = null, groups = null, cells = {}, last = {}, chg = {}, hist = [], lastSample = -1, lastRelays = '', msg = '', chart = null, editingVar = null;

  function bind() {
    emu = A.SIM && A.SIM.emu; cells = {}; last = {}; chg = {}; groups = null;
    if (!emu || !Object.keys(emu.vmap).length) return;
    const all = Object.values(emu.vmap), sys = all.filter(v => v[0].startsWith('sys.'));
    groups = {
      status: sys.filter(v => !SETP.test(v[0]) && !INP.test(v[0]) && !/^sys\.Relay\[/.test(v[0])),
      setp: sys.filter(v => SETP.test(v[0])), inp: sys.filter(v => INP.test(v[0])), relay: sys.filter(v => /^sys\.Relay\[/.test(v[0])),
      mb: all.filter(v => v[0].startsWith('ModbusDATA[')),
      other: all.filter(v => !v[0].startsWith('sys.') && !v[0].startsWith('ModbusDATA[')),
    };
    for (const v of all) last[v[0]] = emu.readVar(v);
  }
  const fmt = (v, x) => { if (x === null || x === undefined) return '—'; if (v[2] === 'f32' || v[2] === 'f64') return Number.isFinite(x) ? (Math.abs(x) >= 1000 ? x.toFixed(0) : x.toFixed(2)) : String(x); if (v[2] === 'u16' && x > 32767 && v[0].startsWith('ModbusDATA')) return `${x} (${x - 65536})`; return String(x); };
  const nameOf = (n, x) => NAMES[n] && NAMES[n][x] !== undefined ? ` <span class="mute">${esc(String(NAMES[n][x]).split(' - ')[0].slice(0, 28))}</span>` : '';
  function row(v, label) {
    const n = v[0], w = cfg.watch.includes(n), b = cfg.brk.includes(n);
    return `<tr data-n="${esc(n)}"><td class="mono" style="font-size:12.5px">${esc(label || n.replace(/^sys\./, ''))}</td><td class="mono n" data-v="${esc(n)}" style="white-space:nowrap"></td>
      <td style="white-space:nowrap"><button class="btn sm dbb ${w ? '' : 'gh'}" data-w="${esc(n)}" title="Show on the chart">📈</button> <button class="btn sm dbb ${b ? '' : 'gh'}" data-b="${esc(n)}" title="Pause the simulation when this value changes">⏸</button> <button class="btn sm dbb gh" data-e="${esc(n)}" title="Change the value in MCU memory">✎</button></td></tr>`;
  }
  const tbl = (list, lab) => `<div class="scroll" style="max-height:440px;overflow:auto"><table>${list.map(v => row(v, lab && lab(v))).join('')}</table></div>`;
  function layout() {
    const s = A.SIM;
    if (!s) return;
    if (!emu) { $('#dbgBody').innerHTML = `<div class="card"><p>Controller is OFF (no 12 V or SW1 off): there is no running firmware to read. Start the simulation in the Wiring view.</p></div>`; return; }
    if (!groups) { $('#dbgBody').innerHTML = `<div class="card"><p>This firmware has <b>no debug info</b>, so variable names and addresses are not known. Build the <b>Debug</b> configuration in STM32CubeIDE (option <code>-g</code>, the default) and upload that <code>.elf</code>.</p></div>`; return; }
    const q = cfg.q.trim().toLowerCase(), other = groups.other.filter(v => !q || v[0].toLowerCase().includes(q));
    $('#dbgBody').innerHTML = `
      <div class="grid3" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:12px">
        <div class="card"><h2>Status, issue and timers (sys)</h2>${tbl(groups.status)}</div>
        <div class="card"><h2>Inputs the firmware sees (sys)</h2>${tbl(groups.inp)}<h2 style="margin-top:12px">Relays (sys.Relay)</h2>${tbl(groups.relay, v => 'Relay[' + v[0].match(/\d+/)[0] + ']')}</div>
        <div class="card"><h2>Setpoints (sys)</h2>${tbl(groups.setp)}</div>
        <div class="card"><h2>Modbus registers (main ↔ UI board)</h2><p class="mute" style="margin:0 0 6px">Meaning found by matching values with sys fields; others are unknown (—).</p>${tbl(groups.mb, v => { const i = +v[0].match(/\d+/)[0]; return `${i} ${MB[i] || '—'}`; })}</div>
        <div class="card"><h2>Other firmware variables</h2><input class="num" style="width:100%;text-align:left;margin-bottom:6px" id="dbgQ" placeholder="Search by name, e.g. dcooling" value="${esc(cfg.q)}">${tbl(other)}</div>
      </div>`;
    cells = {}; document.querySelectorAll('#dbgBody [data-v]').forEach(td => cells[td.dataset.v] = td);
    const qi = $('#dbgQ'); if (qi) qi.oninput = () => { cfg.q = qi.value; save(); const p = qi.selectionStart; layout(); const n = $('#dbgQ'); n.focus(); n.setSelectionRange(p, p); };
    update(true);
  }
  function update(force) {
    if (!groups || !emu) return;
    const now = performance.now();
    for (const [n, td] of Object.entries(cells)) {
      if (editingVar === n) continue;
      const v = emu.vmap[n]; if (!v) continue; const x = emu.readVar(v);
      if (x !== last[n]) { chg[n] = now; last[n] = x; }
      const h = fmt(v, x) + nameOf(n, x);
      if (force || td._h !== h) { td.innerHTML = h; td._h = h; }
      const hot = chg[n] && now - chg[n] < 2500; if (td._hot !== hot) { td.style.background = hot ? 'var(--wrbg)' : ''; td._hot = hot; }
    }
  }
  function header() {
    const s = A.SIM; if (!s) return;
    $('#dbgHead').innerHTML = `<b>${esc((A.IMG && A.IMG.name) || 'firmware')}</b> · sim time <span class="mono">${hms(s.t)}</span> · ${A.running ? '<span class="chip ok">running</span>' : '<span class="chip">paused</span>'} · ${emu && groups ? Object.keys(emu.vmap).length + ' variables from debug info' : ''}${s.fx ? ' · <span class="chip wr">what-if fixes ON</span>' : ''}${msg ? `<div style="margin-top:6px"><span class="chip bad">${esc(msg)}</span></div>` : ''}`;
  }

  /* called after every simulation step (0.25 s). Returns true to pause. */
  function after(sim) {
    if (!sim.emu) { if (emu) { emu = null; groups = null; } return false; }
    if (sim.emu !== emu) { bind(); if (!$('#tab-debug').classList.contains('hidden')) layout(); }
    if (!groups) return false;
    if (sim.t - lastSample >= 1) { lastSample = sim.t; hist.push([sim.t, cfg.watch.map(n => emu.vmap[n] ? emu.readVar(emu.vmap[n]) : null)]); if (hist.length > 3600) hist.shift(); }
    if (sim.t - (sim.emu_t0 || 0) < 3) { brkLast = {}; lastRelays = ''; return false; }   // ignore the boot-up changes
    const chk = list => { for (const n of list) { const v = emu.vmap[n]; if (!v) continue; const x = emu.readVar(v); if (brkLast[n] === undefined) { brkLast[n] = x; continue; } if (x !== brkLast[n]) { const o = brkLast[n]; brkLast[n] = x; return `${n.replace(/^sys\./, '')} ${fmt(v, o)} → ${fmt(v, x)}`; } } return null; };
    const list = cfg.brk.slice(); if (cfg.bIssue) list.push('sys.Issue'); if (cfg.bScen) list.push('sys.Scenario');
    let hit = list.length ? chk(list) : null;
    if (cfg.bRelay) { const r = sim.relays.map(x => x ? 1 : 0).join(''); if (lastRelays && r !== lastRelays && !hit) hit = 'relays ' + lastRelays + ' → ' + r; lastRelays = r; }
    if (hit) { msg = `Paused at ${hms(sim.t)}: ${hit}`; sim.ev('Debug: ' + msg, 'warn'); return true; }
    return false;
  }
  let brkLast = {};
  function chartDraw() {
    const el = $('#dbgChart'); if (!el || typeof Chart === 'undefined') return;
    const cols = ['#1d5bbf', '#e07b16', '#0f9488', '#7b3fbf', '#c2410c', '#be185d'];
    const ds = cfg.watch.map((n, i) => ({ label: n.replace(/^sys\./, ''), data: hist.filter(h => h[1][i] !== null && h[1][i] !== undefined).map(h => ({ x: h[0], y: h[1][i] })), borderColor: cols[i % 6], backgroundColor: cols[i % 6], pointRadius: 0, borderWidth: 1.6, stepped: !/f32/.test((emu && emu.vmap[n] || [])[2] || ''), yAxisID: i === 0 ? 'y' : 'y1' }));
    if (!chart) {
      const css = getComputedStyle(document.documentElement), grid = css.getPropertyValue('--line'), ink = css.getPropertyValue('--mute');
      chart = new Chart(el, { type: 'line', data: { datasets: ds }, options: { animation: false, maintainAspectRatio: false, parsing: false, normalized: true,
        scales: { x: { type: 'linear', ticks: { color: ink, callback: v => hms(v) }, grid: { color: grid } }, y: { position: 'left', ticks: { color: ink }, grid: { color: grid } }, y1: { position: 'right', ticks: { color: ink }, grid: { display: false } } },
        plugins: { legend: { labels: { color: ink, boxWidth: 12 } }, tooltip: { callbacks: { title: it => hms(it[0].parsed.x) } } } } });
    } else { chart.data.datasets = ds; chart.update('none'); }
  }
  function toggle(list, n, max) { const i = cfg[list].indexOf(n); if (i >= 0) cfg[list].splice(i, 1); else { cfg[list].push(n); if (max && cfg[list].length > max) cfg[list].shift(); } save(); }
  function build_ui() {
    $('#tab-debug').innerHTML = `<style>.dbb{padding:1px 6px!important;min-height:24px!important;font-size:12px}#dbgBody td{padding-top:2px;padding-bottom:2px}</style>
      <div class="card"><h2>Debug: live firmware variables (main board)</h2>
        <p class="mute">Values are read straight from the emulated MCU memory while the real firmware runs, like a debugger, without hardware. Changed values flash yellow. 📈 = add to chart (up to 6), ⏸ = pause when it changes, ✎ = write a new value (the firmware may overwrite it on its next cycle).</p>
        <div id="dbgHead"></div>
        <div class="row"><button class="btn sm" id="dbgRun">▶ Run / ⏸ Pause</button><button class="btn sm gh" id="dbgStep">Step 1 s</button><button class="btn sm gh" id="dbgStep10">Step 10 s</button>
          <span style="margin-left:8px">Pause when:</span><label class="chk"><input type="checkbox" id="dbgBI"> Issue changes</label><label class="chk"><input type="checkbox" id="dbgBS"> Scenario changes</label><label class="chk"><input type="checkbox" id="dbgBR"> Any relay changes</label><button class="btn sm gh" id="dbgClr">Clear pauses</button></div>
        <div style="height:240px"><canvas id="dbgChart"></canvas></div><div class="row"><span class="mute" id="dbgW"></span><button class="btn sm gh" id="dbgHC">Clear chart</button></div>
      </div>
      <div id="dbgEdit"></div><div id="dbgBody"></div>`;
    $('#dbgBI').checked = cfg.bIssue; $('#dbgBS').checked = cfg.bScen; $('#dbgBR').checked = cfg.bRelay;
    $('#dbgBI').onchange = e => { cfg.bIssue = e.target.checked; brkLast = {}; save(); }; $('#dbgBS').onchange = e => { cfg.bScen = e.target.checked; brkLast = {}; save(); }; $('#dbgBR').onchange = e => { cfg.bRelay = e.target.checked; lastRelays = ''; save(); };
    $('#dbgRun').onclick = () => { msg = ''; brkLast = {}; lastRelays = ''; A.running = !A.running; header(); };
    const stepN = n => () => { msg = ''; for (let i = 0; i < n * 4; i++) { A.SIM.step(0.25); if (globalThis.Lab) Lab.tick(A.SIM); if (after(A.SIM)) break; } refresh(true); };
    $('#dbgStep').onclick = stepN(1); $('#dbgStep10').onclick = stepN(10);
    $('#dbgClr').onclick = () => { cfg.brk = []; cfg.bIssue = cfg.bScen = cfg.bRelay = false; msg = ''; save(); build_ui(); bind(); layout(); };
    $('#dbgHC').onclick = () => { hist = []; chartDraw(); };
    $('#tab-debug').onclick = e => {
      const w = e.target.closest('[data-w]'), b = e.target.closest('[data-b]'), ed = e.target.closest('[data-e]');
      if (w) { toggle('watch', w.dataset.w, 6); hist = []; lastSample = -1; w.classList.toggle('gh', !cfg.watch.includes(w.dataset.w)); chartDraw(); wl(); }
      if (b) { toggle('brk', b.dataset.b); brkLast = {}; b.classList.toggle('gh', !cfg.brk.includes(b.dataset.b)); }
      if (ed) edit(ed.dataset.e);
    };
    wl();
  }
  const wl = () => { $('#dbgW').textContent = cfg.watch.length ? 'Chart: ' + cfg.watch.map(n => n.replace(/^sys\./, '')).join(', ') + ' (first on the left axis, others on the right)' : 'Press 📈 on any variable to chart it'; };
  function edit(n) {
    const v = emu && emu.vmap[n]; if (!v) return; editingVar = n;
    $('#dbgEdit').innerHTML = `<div class="card" style="border-color:var(--wr)"><h2>Write to MCU memory</h2><div class="row"><span class="mono">${esc(n)}</span> <span class="mute">(${v[2]} at 0x${v[1].toString(16)})</span>
      <input class="num" id="dbgVal" value="${esc(fmt(v, emu.readVar(v)))}"><button class="btn sm" id="dbgWr">Write</button><button class="btn sm gh" id="dbgCx">Cancel</button></div>
      <p class="mute" style="margin:0">Test use only. The firmware may overwrite the value on its next cycle (setpoints are also copied from the UI board over Modbus).</p></div>`;
    $('#dbgVal').focus(); $('#dbgVal').select();
    const done = () => { editingVar = null; $('#dbgEdit').innerHTML = ''; update(true); };
    $('#dbgCx').onclick = done;
    $('#dbgWr').onclick = () => { const x = +$('#dbgVal').value; if (!isFinite(x)) { $('#dbgVal').style.borderColor = 'var(--bad)'; return; } emu.writeVar(v, x); A.SIM.ev(`Debug: ${n} set to ${x} by hand`, 'warn'); done(); };
    $('#dbgVal').onkeydown = e => { if (e.key === 'Enter') $('#dbgWr').click(); if (e.key === 'Escape') done(); };
  }
  let lastDraw = 0;
  function refresh(force) {
    if ($('#tab-debug').classList.contains('hidden')) return;
    if (A.SIM && A.SIM.emu !== emu) { bind(); layout(); }
    header(); update(force);
    const now = performance.now(); if (force || now - lastDraw > 1000) { lastDraw = now; chartDraw(); }
  }
  globalThis.DBG = {
    after, refresh,
    onShow() { if (!$('#dbgHead')) build_ui(); bind(); layout(); refresh(true); },
    reset() { hist = []; lastSample = -1; brkLast = {}; lastRelays = ''; msg = ''; emu = null; },
    init() { build_ui(); },
  };
})();
