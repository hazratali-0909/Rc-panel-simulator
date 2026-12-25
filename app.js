/* app.js - UI for the browser simulator. */
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hms = t => { t = Math.floor(t); return [t / 3600 | 0, (t / 60 | 0) % 60, t % 60].map(x => String(x).padStart(2, '0')).join(':'); };
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } } };
const PANEL = Object.assign({ id: 'refer', fw: 'fw_p2c34.json', ui: 'fw_ui_u3.json', comp: 'components.json', report: 'report_default.json', mainName: 'P2C34', uiName: 'RC_UI_U3', compKey: 'rs2_components', uiKey: 'rs2_ui_emu', fwKey: '' }, globalThis.PANEL || {});
const BMC = PANEL.id === 'bmc';
let SEL = 'mains', UIIMG = null, DEFUI = null, IMG = null, DEFIMG = null, COMP_DEF = null, COMP = null, SIM = null, running = false, speed = 10, ratio = 0, REPORT = [], PCB = null, editing = null;

async function getJson(name) {
  $('#loadmsg').textContent = name;
  if (globalThis.SB && SB.client && SB.isPrivate(name)) return SB.getJson(name);
  const r = await fetch(name); if (!r.ok) throw new Error(name + ': ' + r.status); return r.json();
}
async function boot() {
  try {
    const [fw, comp, rep, uifw] = await Promise.all([getJson(PANEL.fw), getJson(PANEL.comp), getJson(PANEL.report), getJson(PANEL.ui)]);
    DEFIMG = IMG = FwEmu.imageFromJson(fw); DEFUI = UIIMG = FwEmu.imageFromJson(uifw); COMP_DEF = comp; REPORT = rep;
    const saved = store.get(PANEL.compKey); COMP = JSON.parse(JSON.stringify(comp));
    // keep only the values the user changed by hand (flag 'user'); everything else follows the file (new datasheets / required specs).
    // Older saves without flags: keep saved values unless the file now has a real value for a saved assumption, or a REQUIRED spec
    if (saved) try { const o = JSON.parse(saved); for (const [k, item] of Object.entries(COMP)) { if (k.startsWith('_') || !o[k]) continue;
      if (o[k].label && o[k].label !== item.label && o._ds_user) item.label = o[k].label;
      for (const [pk, pv] of Object.entries(item)) { const ov = o[k][pk]; if (!(pv && typeof pv === 'object' && 'v' in pv && ov && typeof ov === 'object' && 'v' in ov)) continue; if (o._flags ? !ov.user : ((/assum/i.test(ov.src || '') && !/assum/i.test(pv.src || '')) || (/^REQUIRED/.test(pv.src || '') && !/^REQUIRED/.test(ov.src || '')))) continue; pv.v = ov.v; pv.src = ov.src; if (ov.user) pv.user = 1; } } if (o._ds_user) { const names = new Set((o._datasheets || []).map(d => d.item + '|' + d.model)); COMP._datasheets = (o._datasheets || []).concat((COMP._datasheets || []).filter(d => !names.has(d.item + '|' + d.model) && !(o._ds_deleted || []).includes(d.item + '|' + d.model))); COMP._pending = o._pending || COMP._pending; COMP._ds_user = 1; COMP._ds_deleted = o._ds_deleted || []; } } catch (e) { }
    await restoreFw();
    newSim(); $('#load').classList.add('hidden'); Wiring.build($('#dwg'), k => { SEL = k; inspector(true); }); show('wiring'); initCharts(); renderReport(); inspector(true);
    if (globalThis.Lab) await Lab.init(); if (globalThis.DBG) DBG.init(); loop();
  } catch (e) { $('#loadmsg').textContent = ''; $('#err').textContent = 'Load error: ' + e.message; }
}
function newSim() {
  const useUi = store.get(PANEL.uiKey) !== '0';
  SIM = new Plant.Sim(IMG, COMP, 12345, UIIMG); SIM.ui.emulate_ui = useUi && !!UIIMG;
  $('#fwname').textContent = $('#fwname2').textContent = IMG.name || 'firmware';
  $('#uiName').textContent = $('#uiName2').textContent = SIM.ui.emulate_ui ? (UIIMG.name || PANEL.uiName) : 'off (registers written by simulator)';
  $('#uiEmuChk').checked = SIM.ui.emulate_ui;
  if (globalThis.Lab) Lab.attach(SIM); if (globalThis.DBG) DBG.reset();
}

// ---------------- tabs
function show(tab) {
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  ['wiring', 'live', 'report', 'lab', 'debug', 'pcb', 'comp', 'fw', 'help'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== tab));
  if (tab === 'comp') renderComp(); if (tab === 'pcb') loadPcb(); if (tab === 'report') renderReport();
  if (tab === 'lab' && globalThis.Lab) Lab.onShow(); if (tab === 'debug' && globalThis.DBG) DBG.onShow();
}
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => show(b.dataset.tab));

// ---------------- simulation loop (time-sliced so the page stays responsive)
let last = performance.now(), lastRender = 0, lastChart = 0;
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
  if (now - lastRender > 250) { lastRender = now; if (!$('#tab-live').classList.contains('hidden')) render(); else if (!$('#tab-wiring').classList.contains('hidden')) renderWiring(); else { header(); if (globalThis.DBG) DBG.refresh(); } }
  if (now - lastChart > 2000) { lastChart = now; if (!$('#tab-wiring').classList.contains('hidden')) charts(); }
  setTimeout(loop, 16);
}
$('#runbtn').onclick = () => { running = !running; header(); };
$('#speed').onchange = e => speed = +e.target.value;
$('#stepbtn').onclick = () => { for (let i = 0; i < 4; i++) { if (globalThis.Lab) Lab.tick(SIM); SIM.step(0.25); if (globalThis.DBG) DBG.after(SIM); } rerender(); };
$('#resetbtn').onclick = () => { newSim(); inspector(true); rerender(); charts(); };
$('#brkbtn').onclick = () => { SIM.resetBreakers(); rerender(); };

function header() {
  $('#clock').textContent = hms(SIM ? SIM.t : 0);
  const rb = $('#runbtn'); rb.textContent = running ? '⏸ Pause' : '▶ Run'; rb.className = 'hb ' + (running ? 'stop' : 'go');
  $('#ratio').textContent = running ? `${ratio.toFixed(0)}× real time` : 'paused';
}
const rerender = () => { if (!$('#tab-wiring').classList.contains('hidden')) renderWiring(); else render(); };
const act = (fn) => { fn(); SIM.ev('User change'); rerender(); };

// ---------------- inputs
function seg(id, val, cb, col) {
  $('#' + id).querySelectorAll('button').forEach(b => {
    const on = String(b.dataset.v) === String(val); b.className = on ? 'on ' + (col ? (col[b.dataset.v] || '') : '') : '';
    b.onclick = () => cb(b.dataset.v);
  });
}
$('#mainsV').oninput = e => $('#mainsVv').textContent = e.target.value + ' V';
$('#mainsV').onchange = e => act(() => SIM.ui.mains_V = +e.target.value);
if ($('#liV')) { $('#liV').oninput = e => $('#liVv').textContent = e.target.value + ' V'; $('#liV').onchange = e => act(() => SIM.ui.li_V_ocv = +e.target.value); }
if ($('#carV')) $('#carV').onchange = e => act(() => SIM.ui.car_V = +e.target.value);
if ($('#fill100')) { $('#fill100').onclick = () => act(() => SIM.fillMilk(100)); $('#fill300').onclick = () => act(() => SIM.fillMilk(300)); }

$('#physics').onchange = e => act(() => SIM.ui.physics = e.target.checked);
if ($('#uiboot')) $('#uiboot').onchange = e => act(() => SIM.ui.ui_on_at_boot = e.target.checked ? 1 : 0);
['mainsV', 'liV', 'carV'].filter(id => $('#' + id)).forEach(id => { $('#' + id).onfocus = () => editing = id; $('#' + id).onblur = () => editing = null; });
const MODES = BMC ? [] : [['auto', 'Auto'], ['standby', 'Standby'], ['charging', 'Charging'], ['thermal_cooling', 'Thermal cool'], ['d_cooling', 'D_Cooling'], ['defrost', 'Defrost'], ['manual', 'Manual']];
if ($('#rmodes')) { $('#rmodes').innerHTML = MODES.map(([k, n]) => `<button class="btn gh sm" data-m="${k}">${n}</button>`).join('');
document.querySelectorAll('#rmodes button').forEach(b => b.onclick = () => { $('#rreply').textContent = 'Reply: ' + SIM.remote(`"c":"mode","v":"${b.dataset.m}"`); render(); });
$('#rman').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `<label><input type="checkbox" data-r="${i}">${i}</label>`).join(' ');
$('#rsend').onclick = () => { const bits = [...document.querySelectorAll('#rman input')].map(x => x.checked ? 1 : 0).join(''); $('#rreply').textContent = 'Reply: ' + SIM.remote(`"c":"relay","r":"${bits}"`) + ' (Manual mode only)'; render(); }; }

// ---------------- render live
function render() {
  if (!SIM) return; header();
  const s = SIM, u = s.ui, fw = s.fw;
  seg('mains', u.mains_on ? 1 : 0, v => act(() => u.mains_on = v === '1'), { 1: 'g', 0: 'r' });
  if ($('#boardsw')) seg('boardsw', u.board_sw !== 0 ? 1 : 0, v => act(() => u.board_sw = +v), { 1: 'g', 0: 'r' });
  if (editing !== 'mainsV') { $('#mainsV').value = u.mains_V; $('#mainsVv').textContent = u.mains_V + ' V'; }
  if ($('#liV') && editing !== 'liV') { $('#liV').value = u.li_V_ocv; $('#liVv').textContent = u.li_V_ocv.toFixed(1) + ' V' + (SIM.li_soc != null ? ` · ${SIM.li_soc.toFixed(0)} %` + (SIM.I_batt < -0.05 ? ' charging' : SIM.I_batt > 0.05 ? ' discharging' : '') : ''); }
  if ($('#carV') && editing !== 'carV') $('#carV').value = u.car_V;
  if (BMC) { seg('agtsw', u.agt_switch ? 1 : 0, v => act(() => u.agt_switch = +v), { 1: 'g' });
    $('#milkInfo').textContent = `Milk ${s.T[1].toFixed(1)} °C (${COMP.milk.volume_L.v} L tank model)` + (s.fill_t !== null && s.fill_t > 0 ? (s.milk_cooled_t !== null ? ` · reached 4 °C ${((s.milk_cooled_t - s.fill_t) / 60).toFixed(0)} min after the last fill` : ` · ${((s.t - s.fill_t) / 60).toFixed(0)} min since the last fill`) : '') + ` · ice bank ${s.T[3].toFixed(1)} °C, ice ${(s.ice * 100).toFixed(0)} %`; }
  seg('power', u.power, v => act(() => setPower(+v)), { 1: 'g', 0: 'r' });
  seg('mode', u.mode_switch, v => act(() => u.mode_switch = +v));
  if ($('#door')) seg('door', u.door_open ? 1 : 0, v => act(() => u.door_open = v === '1'), { 0: 'g', 1: 'r' });
  $('#physics').checked = u.physics; if ($('#uiboot')) $('#uiboot').checked = !!u.ui_on_at_boot;
  const ae = document.activeElement;
  if (!(ae && ae.dataset && ae.dataset.di)) {
    $('#ditab').innerHTML = Object.entries(Plant.DI_NAME).map(([i, n]) => { const f = s.force_di[i], v = s.di[i];
      return `<tr><td>${esc(n)}</td><td><span class="chip ${v ? 'ok' : 'bad'}">${v ? 'Closed' : 'Open'}</span></td><td><select class="sm" data-di="${i}"><option value="a"${f === null ? ' selected' : ''}>Auto</option><option value="1"${f === true ? ' selected' : ''}>Force closed</option><option value="0"${f === false ? ' selected' : ''}>Force open</option></select></td></tr>`; }).join('');
    document.querySelectorAll('[data-di]').forEach(x => x.onchange = () => { act(() => s.force_di[x.dataset.di] = x.value === 'a' ? null : x.value === '1'); x.blur(); });
  }
  if (!(ae && ae.dataset && ae.dataset.sens)) {
    $('#stab').innerHTML = Object.entries(Plant.T_NAME).map(([i, n]) => { const f = s.force_t[i], v = s.temps[i];
      const cur = f !== null && f > -900 ? f : (v > -900 ? +v : 25);
      return `<tr><td>${esc(n)}</td><td class="n"><b>${v <= -900 ? 'FAIL' : (+v).toFixed(1)}</b></td><td style="white-space:nowrap"><button class="btn gh sm" data-fail="${i}">Fail</button> <button class="btn gh sm" data-auto="t.${i}">Auto</button>${f !== null ? ' <span class="chip wr">forced</span>' : ''}</td></tr>
        <tr><td colspan="3" style="border-top:0;padding-top:0"><div style="display:flex;align-items:center;gap:6px"><button class="btn gh sm" data-tstep="${i}" data-d="-1" title="−1 °C">−</button><input type="range" min="-40" max="100" step="0.5" value="${cur}" data-sens="r.${i}" data-tslide="${i}" style="flex:1;min-width:60px" title="Drag: -40 to 100 °C"><button class="btn gh sm" data-tstep="${i}" data-d="1" title="+1 °C">+</button><input class="num" style="width:62px" data-sens="t.${i}" value="${f ?? ''}" placeholder="auto"></div></td></tr>`; }).join('') +
      (BMC ? [1] : [1, 2, 3]).map(i => { const f = s.force_p[i], v = s.press[i], nm = BMC ? Plant.P_NAME[i] : ['', 'Pressure 1 (high side)', 'Pressure 2 (low side)', 'Pressure 3 (not fitted)'][i];
        return `<tr><td>${nm}</td><td class="n"><b>${v === null ? 'absent' : (+v).toFixed(1)}</b></td><td style="white-space:nowrap"><input class="num" style="width:62px" data-sens="p.${i}" value="${f ?? ''}" placeholder="auto"> <button class="btn gh sm" data-auto="p.${i}">Auto</button>${f !== null ? ' <span class="chip wr">forced</span>' : ''}</td></tr>`; }).join('');
    document.querySelectorAll('[data-sens]').forEach(x => x.onkeydown = e => { if (e.key === 'Enter') { const [g, i] = x.dataset.sens.split('.'); act(() => (g === 't' ? s.force_t : s.force_p)[i] = x.value === '' ? null : (g === 't' ? clampT(+x.value) : +x.value)); x.blur(); } });
    document.querySelectorAll('[data-fail]').forEach(x => x.onclick = () => act(() => s.force_t[x.dataset.fail] = -999));
    document.querySelectorAll('[data-tslide]').forEach(x => { x.oninput = () => { s.force_t[x.dataset.tslide] = clampT(+x.value); const t = x.parentNode.querySelector('[data-sens^="t."]'); if (t) t.value = x.value; }; x.onchange = () => { act(() => s.force_t[x.dataset.tslide] = clampT(+x.value)); x.blur(); }; });
    document.querySelectorAll('[data-tstep]').forEach(x => x.onclick = () => { const i = x.dataset.tstep, f = s.force_t[i], base = f !== null && f > -900 ? f : (s.temps[i] > -900 ? +s.temps[i] : 25); act(() => s.force_t[i] = clampT(Math.round((base + +x.dataset.d) * 10) / 10)); });
    document.querySelectorAll('[data-auto]').forEach(x => x.onclick = () => { const [g, i] = x.dataset.auto.split('.'); act(() => (g === 't' ? s.force_t : s.force_p)[i] = null); });
  }
  $('#finj').innerHTML = Object.entries(Plant.FAULT_INJ).map(([k, n]) => `<label class="chk"><input type="checkbox" data-fi="${k}"${s.finj[k] ? ' checked' : ''}> ${esc(n)}</label>`).join('');
  document.querySelectorAll('[data-fi]').forEach(x => x.onchange = () => act(() => s.finj[x.dataset.fi] = x.checked));
  // firmware
  $('#scen').textContent = s.ctrl_on ? (Plant.SCEN[fw.scen] ?? fw.scen) : 'Controller OFF';
  $('#scenT').className = 'tile ' + (!s.ctrl_on || fw.scen === 255 ? 'bad' : fw.scen ? 'ok' : '');
  $('#issue').textContent = fw.issue ? fw.issue + ' · ' + (Plant.ISSUE[fw.issue] || '') : 'None';
  $('#issT').className = 'tile ' + (fw.issue ? 'bad' : 'ok');
  const ch = (id, txt, cls) => { const e = $('#' + id); e.textContent = txt; e.className = 'chip ' + (cls || ''); };
  ch('ctrl', s.ctrl_on ? 'Controller ON' : 'Controller OFF', s.ctrl_on ? 'ok' : 'bad'); ch('pwr', 'UI power ' + (fw.pwr ? 'ON' : 'OFF'), fw.pwr ? 'ok' : 'wr');
  ch('sw', 'Switch: ' + (fw.sw ? 'Cooling' : 'Charging')); ch('cw', BMC ? `Comp wait ${(fw.cw || [0, 0]).join(' / ')}` : 'Comp wait ' + fw.compwait + ' s');
  $('#relays').innerHTML = s.relays.map((on, i) => { const I = s.relay_I[i + 1] || 0;
    return `<div class="rl ${on ? 'on' : ''}"><span class="lamp"></span><b>R${i + 1}</b><div class="ld">${esc(Plant.RELAY_LOAD[i + 1])}</div><div class="mute">${on ? I.toFixed(2) + ' A' : 'off'}</div><div class="bar ${I > 5 ? 'hot' : ''}"><div style="width:${Math.min(100, I / 5 * 100)}%"></div></div></div>`; }).join('');
  const sp = s.setpoints(), row = ks => `<tr>${ks.map(k => `<td><span class="mute">${k}</span> ${sp[k] ?? ''}</td>`).join('')}</tr>`;
  $('#sptab').innerHTML = s.emu ? row(['SP1', 'SP2', 'SP3', 'SP4', 'SP5']) + row(['DP1', 'DP2', 'DP3', 'DP4', 'DP5']) + (BMC ? row(['TM1', 'TM2', 'DT2', 'DT5', 'DCoolMin']) : row(['TM1', 'DT2', 'DT4', 'DT5', 'DCVal2'])) : '<tr><td class="mute">controller off</td></tr>';
  const ev = $('#evlog'), bottom = ev.scrollTop + ev.clientHeight >= ev.scrollHeight - 20;
  ev.innerHTML = s.events.slice(-150).map(e => `<div class="${e.kind}">${hms(e.t)} ${esc(e.text)}</div>`).join(''); if (bottom) ev.scrollTop = ev.scrollHeight;
  const N = (nm, st, cls) => `<div class="node ${cls || ''}"><div class="nm">${nm}</div><div class="st">${esc(st)}</div></div>`, A = '<span class="ar">→</span>';
  if (BMC) bmcChain(s, N, A); else {
  const inv = s.src.startsWith('mains') ? 'bypass' : s.src.startsWith('inverter') ? 'battery' : 'OFF';
  $('#chain').innerHTML = [N('Mains', u.mains_on ? u.mains_V + ' V' : 'OFF', u.mains_on ? 'ok' : 'bad'), A, N('Q1 ' + COMP.Q1.In.v + ' A', s.q1.tripped ? 'TRIPPED' : 'closed', s.q1.tripped ? 'bad' : 'ok'), A,
    N('K0 → DI1', s.k0 ? 'closed' : 'open', s.k0 ? 'ok' : 'wr'), A, N('Inverter', inv, inv === 'OFF' ? 'bad' : inv === 'battery' ? 'wr' : 'ok'), A,
    N('Q2 25 A', s.q2.tripped ? 'TRIPPED' : 'closed', s.q2.tripped ? 'bad' : 'ok'), A, N('L bus', s.VL.toFixed(0) + ' V', s.VL < 150 ? 'bad' : s.VL < 196 ? 'wr' : 'ok'),
    '<div style="flex-basis:100%"></div>', N('VPRD2M → DI3', s.vprd_ok ? 'OK' : 'TRIP', s.vprd_ok ? 'ok' : 'bad'), N('12 V supply', s.ctrl_on ? s.I12.toFixed(2) + ' A' : 'OFF', s.ctrl_on ? 'ok' : 'bad'),
    (() => { const se = s.sense || {}; const lt = se.lowTrip || 68; const fw = se.fw72 ?? s.li_V; const show = u.ext72 || se.sat || Math.abs(fw - s.li_V) > 0.5;
      return N('Li batt' + (u.ext72 ? ` + ${u.ext72_k}k` : ''), s.li_V.toFixed(1) + ' V' + (show ? ` → ${fw.toFixed(1)} V${se.sat ? ' SAT' : ''}` : ''), se.sat || se.ropen ? 'bad' : s.li_V < lt ? 'wr' : 'ok'); })(), N('Batt current', s.I_batt.toFixed(0) + ' A'), N('PS1 → DI4', s.ps1_open ? 'OPEN' : 'closed', s.ps1_open ? 'bad' : 'ok')].join('');
  const cst = s.comp_run ? 'RUNNING' : (s.comp_start_t !== null ? 'STARTING' : 'OFF'), R = s.relays, fi = s.finj;
  $('#loads').innerHTML = [N('K1 contactor', s.k1 ? 'closed' : 'open', s.k1 ? 'ok' : ''), A, N('Compressor', cst, cst === 'RUNNING' ? 'ok' : cst === 'STARTING' ? 'wr' : ''),
    N('Cond fan', R[1] ? (fi.cond_fan_fail ? 'FAILED' : 'on') : 'off', R[1] ? (fi.cond_fan_fail ? 'bad' : 'ok') : ''),
    N('Evap fan', R[2] ? (fi.evap_fan_fail ? 'FAILED' : 'on') : 'off', R[2] ? (fi.evap_fan_fail ? 'bad' : 'ok') : ''),
    N('Chg relay', s.chg_on ? 'on' : (R[8] ? 'NO SUPPLY' : 'off'), s.chg_on ? 'ok' : (R[8] ? 'bad' : '')), N('Evap frost', s.frost.toFixed(2), s.frost > 1 ? 'wr' : '')].join('');
  }
  const tot = Object.values(s.I).reduce((a, b) => a + b, 0);
  $('#curtab').innerHTML = Object.entries(s.I).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v.toFixed(2)} A</td></tr>`).join('') + `<tr><th>${BMC ? "Total on L1" : "Total from L bus"}</th><th class="n">${tot.toFixed(2)} A</th></tr>`;
  const all = s.activeFaults(), a1 = all.filter(f => f.active), old = all.filter(f => !f.active);
  $('#faults').innerHTML = (a1.length ? a1.map(f => fh(f)).join('') : '<div class="mute">No faults right now.</div>') + (old.length ? `<details><summary class="mute">Earlier faults (${old.length})</summary>${old.map(f => fh(f, 1)).join('')}</details>` : '');
}
const fh = (f, o) => `<div class="fault ${f.sev} ${o ? 'old' : ''}"><div class="ft">${esc(f.title)} <span class="mute">· ${hms(f.first)}${f.count > 1 ? ' · ' + f.count + '×' : ''}</span></div><div>${esc(f.detail)}</div>${f.fix ? `<div class="fx">➜ ${esc(f.fix)}</div>` : ''}</div>`;

// ---------------- charts
const C = {};
function mk(id, series, opts = {}) {
  if (typeof Chart === 'undefined') return;
  const css = getComputedStyle(document.documentElement), grid = css.getPropertyValue('--line'), ink = css.getPropertyValue('--mute');
  C[id] = new Chart($('#' + id), { type: 'line', data: { datasets: series.map(([l, c, ax]) => ({ label: l, data: [], borderColor: c, backgroundColor: c, borderWidth: 1.6, pointRadius: 0, yAxisID: ax || 'y', stepped: opts.stepped })) },
    options: { animation: false, parsing: false, normalized: true, maintainAspectRatio: false, interaction: { mode: 'nearest', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, color: ink } } },
      scales: Object.assign({ x: { type: 'linear', ticks: { callback: v => hms(v), color: ink, maxTicksLimit: 6 }, grid: { color: grid } }, y: { ticks: { color: ink }, grid: { color: grid } } }, opts.scales || {}) } });
}
function initCharts() {
  mk('chT', BMC ? [['T1 milk', '#1d5bbf'], ['T2 storage coil', '#0f9488'], ['T3 storage', '#7b3fbf'], ['T4 comp 1 disch.', '#7f8c8d'], ['T5 comp 2 disch.', '#e07b16']] : [['T1 room', '#1d5bbf'], ['T2 evap', '#0f9488'], ['T3 tank', '#7b3fbf'], ['T4 suction', '#7f8c8d'], ['T5 discharge', '#e07b16']]);
  mk('chE', [[BMC ? 'Phase L1 V' : 'L bus V', '#1d5bbf'], [BMC ? 'L1 current A' : 'Current A', '#bf2f24', 'y1'], [BMC ? 'Ice %' : 'Li batt V', '#7b3fbf']], { scales: { y1: { position: 'right', grid: { drawOnChartArea: false } } } });
  mk('chP', BMC ? [['Comp 1 high side (sensor)', '#bf2f24'], ['Comp 2 high side (model)', '#1d5bbf']] : [['High side', '#bf2f24'], ['Low side', '#1d5bbf']]);
  mk('chR', ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'].map((r, i) => [r, ['#bf2f24', '#e07b16', '#0f9488', '#7f8c8d', '#1d5bbf', '#7b3fbf', '#c25a0c', '#2c3e50', '#17803d'][i]]), { stepped: true, scales: { y: { min: 0, max: 10, ticks: { callback: v => v >= 1 && v <= 9 && v % 1 === 0 ? 'R' + v : '' } } } });
}
function charts() {
  if (!C.chT || !SIM) return;
  const h = SIM.hist, put = (id, i, f) => C[id].data.datasets[i].data = h.map(p => ({ x: p.t, y: f(p) }));
  ['T1', 'T2', 'T3', 'T4', 'T5'].forEach((k, i) => put('chT', i, p => p[k] <= -900 ? null : p[k]));
  put('chE', 0, p => p.VL); put('chE', 1, p => p.I); put('chE', 2, p => p.li); put('chP', 0, p => p.P1); put('chP', 1, p => p.P2);
  for (let r = 0; r < 9; r++) put('chR', r, p => r + 1 + ((p.R >> r) & 1) * 0.7 - 0.35);
  Object.values(C).forEach(c => { if (c.canvas.id.startsWith('ch')) c.update(); });
}

// ---------------- report
function renderReport(state) {
  $('#repBody').innerHTML = REPORT.map(x => {
    const sc = [...new Set(x.scenarios.map(s => s[1]))].join(' → ');
    const iss = [...new Set(x.issues.filter(i => !i[1].startsWith('0 ')).map(i => i[1]))].join(', ');
    const fl = x.faults.map(f => `<div style="margin-bottom:5px"><span class="pill ${f.sev}">${f.sev}</span> <b>${esc(f.title)}</b> <span class="mute">(${hms(f.first)}${f.count > 1 ? ', ' + f.count + '×' : ''})</span><div class="mute">${esc(f.detail)}</div></div>`).join('') || '<span class="chip ok">No fault</span>';
    const st = x.stats;
    return `<tr style="vertical-align:top"><td><b>${esc(x.desc)}</b><div class="mute">${x.actions.map(a => hms(a[0]) + ' ' + esc(a[1])).join('; ') || '—'} · ${Math.round(x.duration / 60)} min</div></td><td>${esc(sc)}${iss ? `<div class="mute">Issues: ${esc(iss)}</div>` : ''}</td><td>${fl}</td>
    <td class="mute">Comp starts ${st.comp_starts}<br>Boots ${st.ctrl_boots}<br>L bus min ${st.VL_min} V<br>I max ${st.I_max} A<br>${BMC ? 'Discharge' : 'T5'} max ${st.T5_max} °C<br>High side max ${st.P1_max} bar<br>${BMC ? 'Milk' : 'Room'} ${st.T1_end} °C</td></tr>`; }).join('');
  if (state) $('#repState').textContent = state;
}
let repBusy = false;
$('#repRun').onclick = () => {
  if (repBusy) return; repBusy = true; const out = []; let i = 0, run = null; const list = Scen.SCENARIOS.concat(globalThis.Lab ? Lab.myScenarios() : []);
  const tick = () => {
    try {
      if (!run) run = new Scen.ScenarioRun(IMG, COMP, list[i]);
      const end = performance.now() + 60; let f = 0;
      while (!run.done && performance.now() < end) f = run.advance(20);
      $('#repBar').style.width = ((i + f) / list.length * 100) + '%';
      $('#repState').textContent = `Running: ${list[i][1]} (${i + 1}/${list.length})`;
      if (run.done) { out.push(run.result()); run = null; i++; REPORT = out.slice(); renderReport(); }
      if (i < list.length) setTimeout(tick, 0); else { repBusy = false; $('#repState').textContent = `Done: ${out.length} conditions (your component values)${list.length > Scen.SCENARIOS.length ? ', including ' + (list.length - Scen.SCENARIOS.length) + ' of my test scenarios (★)' : ''}`; }
    } catch (e) { repBusy = false; $('#repState').textContent = 'Error: ' + e.message; }
  };
  tick();
};
$('#repCopy').onclick = async () => {
  const txt = REPORT.map(x => `## ${x.desc}\nFirmware: ${[...new Set(x.scenarios.map(s => s[1]))].join(' -> ')}\n` + x.faults.map(f => `- ${f.sev}: ${f.title} (${hms(f.first)}${f.count > 1 ? ', ' + f.count + 'x' : ''}) - ${f.detail}${f.fix ? ' => ' + f.fix : ''}`).join('\n')).join('\n\n');
  try { await navigator.clipboard.writeText(txt); $('#repState').textContent = 'Report copied'; } catch (e) { $('#repState').textContent = 'Copy failed (blocked by the browser)'; }
};

// ---------------- PCB (precomputed ngspice)
let pcbSim = 'buck', pcbPreset = null;
async function loadPcb() {
  if (!PCB) { try { $('#pcbStatus').textContent = 'loading…'; PCB = await getJson('pcb_results.json'); } catch (e) { $('#pcbStatus').textContent = e.message; return; } }
  renderPcb();
}
function renderPcb() {
  seg('pcbSim', pcbSim, v => { pcbSim = v; pcbPreset = null; renderPcb(); });
  const runs = PCB.runs.filter(r => r.sim === pcbSim); if (!pcbPreset) pcbPreset = runs[0].preset;
  $('#pcbPresets').innerHTML = runs.map(r => `<button class="btn ${r.preset === pcbPreset ? '' : 'gh'} sm" data-p="${esc(r.preset)}"><span class="pill ${r.status === 'PASS' ? 'INFO' : r.status}">${r.status}</span> ${esc(r.preset)}</button>`).join('');
  document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { pcbPreset = b.dataset.p; renderPcb(); });
  const r = runs.find(x => x.preset === pcbPreset), meta = PCB.sims[pcbSim];
  $('#pcbStatus').textContent = r.status; $('#pcbTile').className = 'tile ' + (r.status === 'PASS' ? 'ok' : 'bad'); $('#pcbDesc').textContent = meta.desc;
  $('#pcbChecks').innerHTML = r.checks.map(c => `<span class="chip ${c.status === 'PASS' ? 'ok' : c.status === 'WARN' ? 'wr' : 'bad'}">${esc(c.value)} · ${esc(c.name)}</span>`).join(' ');
  $('#pcbParams').innerHTML = '<tr><th>Name</th><th>Value</th><th>Part</th></tr>' + Object.entries(r.params).map(([k, v]) => `<tr><td><code>${k}</code> ${esc(meta.params[k].label)}</td><td class="n">${esc(v)} ${esc(meta.params[k].unit)}</td><td class="mute">${esc(meta.params[k].part)}</td></tr>`).join('');
  Object.keys(C).filter(k => k.startsWith('pcb')).forEach(k => { C[k].destroy(); delete C[k]; });
  $('#pcbCharts').innerHTML = r.charts.map((c, i) => `<div class="card"><h2>${esc(c.title)}</h2><div class="fig"><canvas id="pcb${i}"></canvas></div></div>`).join('');
  if (typeof Chart === 'undefined') return;
  const cols = ['#1d5bbf', '#e07b16', '#0f9488', '#7b3fbf', '#c2410c', '#be185d', '#4d7c0f'];
  r.charts.forEach((c, i) => {
    const ds = c.series.map((s, j) => ({ label: s.name, data: s.points.map(p => ({ x: p[0], y: p[1] })), borderColor: cols[j], backgroundColor: cols[j], borderWidth: 1.4, pointRadius: c.series.length > 1 || s.points.length > 60 ? 0 : 3 }));
    if (c.limit != null) { const xs = c.series[0].points.map(p => p[0]); ds.push({ label: 'Limit ' + c.limit + ' ' + c.y_label, data: [{ x: Math.min(...xs), y: c.limit }, { x: Math.max(...xs), y: c.limit }], borderColor: '#999', borderDash: [6, 4], pointRadius: 0, borderWidth: 1 }); }
    C['pcb' + i] = new Chart($('#pcb' + i), { type: 'line', data: { datasets: ds }, options: { animation: false, parsing: false, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { x: { type: 'linear', title: { display: true, text: c.x_label } }, y: { title: { display: true, text: c.y_label } } } } });
  });
}

// ---------------- components
function renderComp() {
  const ti = (f, i, v, w, ph) => `<input class="num" style="width:${w};text-align:left" data-ds="${i}.${f}" value="${esc(v)}" placeholder="${ph}">`;
  const dsT = `<h3 style="font-size:15px;margin:10px 0 6px">Datasheets received <span class="mute" style="font-weight:400;font-size:12px">(edit any cell, add or delete rows; changes save automatically)</span></h3><div class="scroll"><table><tr><th>Component</th><th>Model</th><th>Key specs</th><th>Used in simulation</th><th></th></tr>${(COMP._datasheets || []).map((d, i) =>
    `<tr><td>${ti('item', i, d.item, '210px', 'component')}</td><td>${ti('model', i, d.model, '250px', 'model / part no.')}${d.file ? `<div><a href="${esc(d.file)}" target="_blank" rel="noopener" download>📎 ${esc(d.file.split('/').pop())}</a></div>` : d.fid ? `<div><button class="btn sm gh" data-dsopen="${esc(d.fid)}" data-fname="${esc(d.fname || 'datasheet')}">📎 ${esc(d.fname || 'file')}</button></div>` : ''}</td><td><textarea class="num" style="width:520px;min-height:64px;text-align:left;font:inherit;resize:vertical" data-ds="${i}.specs" placeholder="key specs from the nameplate / datasheet">${esc(d.specs)}</textarea></td><td>${ti('used', i, d.used, '190px', 'parameters')}</td><td><button class="btn sm gh" data-dsdel="${i}" title="Delete this datasheet">✕</button></td></tr>`).join('')}</table></div>
    <div class="row"><button class="btn sm" id="dsAdd">+ Add datasheet</button><label class="btn sm gh" style="cursor:pointer">⬆ Upload datasheet (PDF / photo)<input type="file" id="dsFile" accept=".pdf,image/*" style="display:none"></label><span class="mute">PDF text is read and filled in automatically; check the row, then enter the values in the parameter tables below.</span></div>` +
    `<h3 style="font-size:15px;margin:14px 0 6px">Still missing (assumed values in use)</h3><div>${(COMP._pending || []).map((p, i) => `<span class="chip wr" style="margin:2px">${esc(p)} <button class="btn sm gh" style="padding:0 5px;min-height:0" data-pdel="${i}" title="Remove (datasheet received)">✕</button></span>`).join(' ')}</div>
    <div class="row"><input class="num" style="width:320px;text-align:left" id="pendNew" placeholder="Add a missing item, e.g. Agitator motor rating"><button class="btn sm gh" id="pendAdd">Add</button></div>`;
  $('#compBody').innerHTML = dsT + Object.entries(COMP).filter(([k]) => !k.startsWith('_')).map(([dev, d]) => `<h3 style="font-size:14px;margin:16px 0 4px"><input class="num" style="width:min(640px,90%);text-align:left;font-weight:600" data-lbl="${esc(dev)}" value="${esc(d.label || dev)}" title="Component name / model (editable)"></h3>
  <div class="scroll"><table><tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Source</th><th>Note</th></tr>${Object.entries(d).filter(([, v]) => typeof v === 'object').map(([k, f]) =>
    `<tr><td><code>${esc(k)}</code></td><td><input class="num" data-c="${esc(dev)}.${esc(k)}" value="${esc(f.v)}"></td><td>${esc(f.unit)}</td><td><input class="num" style="width:210px;text-align:left" data-s="${esc(dev)}.${esc(k)}" value="${esc(f.src)}"> ${/assum/i.test(f.src) ? '<span class="chip wr">assumed</span>' : '<span class="chip ok">set</span>'}</td><td class="mute">${esc(f.help || '')}</td></tr>`).join('')}</table></div>`).join('');
}
function applyComp(c) { COMP = c; store.set(PANEL.compKey, JSON.stringify(c)); if (SIM) SIM.comp = COMP; renderComp(); }
function compCollect() {
  const c = JSON.parse(JSON.stringify(COMP)); let bad = '';
  document.querySelectorAll('[data-lbl]').forEach(i => { if (c[i.dataset.lbl]) c[i.dataset.lbl].label = i.value.slice(0, 160); });
  document.querySelectorAll('[data-ds]').forEach(i => { const [n, f] = i.dataset.ds.split('.'); if (c._datasheets && c._datasheets[+n]) { c._datasheets[+n][f] = i.value.slice(0, 600); c._ds_user = 1; } });
  document.querySelectorAll('[data-c]').forEach(i => { const [d, k] = i.dataset.c.split('.'); const v = parseFloat(i.value); if (isNaN(v)) bad = d + '.' + k; else { if (v !== COMP[d][k].v) c[d][k].user = 1; c[d][k].v = v; } });
  document.querySelectorAll('[data-s]').forEach(i => { const [d, k] = i.dataset.s.split('.'); const t = i.value.slice(0, 120); if (t !== COMP[d][k].src) c[d][k].user = 1; c[d][k].src = t; });
  c._flags = 1; return { c, bad };
}
function compSaveNow(msg) { const { c, bad } = compCollect(); if (bad) { $('#compMsg').textContent = bad + ': must be a number'; return false; } applyComp(c); $('#compMsg').textContent = msg || 'Saved ✓ The live simulation uses the new values; run the Fault report again.'; return true; }
$('#compBody').addEventListener('change', e => { if (e.target.matches('[data-c],[data-s],[data-ds],[data-lbl]')) compSaveNow('Saved ✓ (' + new Date().toLocaleTimeString() + ')'); });
$('#compBody').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.id === 'dsAdd') { const { c } = compCollect(); (c._datasheets = c._datasheets || []).push({ item: '', model: '', specs: '', used: '' }); c._ds_user = 1; applyComp(c); $('#compMsg').textContent = 'New datasheet row added at the end of the table'; }
  else if (t.dataset.dsdel !== undefined) { const { c } = compCollect(); const d = c._datasheets[+t.dataset.dsdel]; if (!confirm('Delete datasheet "' + (d.model || d.item || 'row') + '"?')) return; (c._ds_deleted = c._ds_deleted || []).push(d.item + '|' + d.model); c._datasheets.splice(+t.dataset.dsdel, 1); c._ds_user = 1; applyComp(c); $('#compMsg').textContent = 'Datasheet deleted'; }
  else if (t.dataset.pdel !== undefined) { const { c } = compCollect(); c._pending.splice(+t.dataset.pdel, 1); c._ds_user = 1; applyComp(c); }
  else if (t.id === 'pendAdd') { const v = $('#pendNew').value.trim(); if (!v) return; const { c } = compCollect(); (c._pending = c._pending || []).push(v.slice(0, 160)); c._ds_user = 1; applyComp(c); }
});

// ---------------- datasheet upload: file kept in this browser (IndexedDB), PDF text read with pdf.js
const DSDB = {
  open() { return new Promise((res, rej) => { try { const r = indexedDB.open('rs2_ds', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }); },
  async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('f', 'readwrite'); tx.objectStore('f').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const r = db.transaction('f').objectStore('f').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
};
let pdfjsP = null;
function loadPdfJs() {
  if (!pdfjsP) pdfjsP = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'vendor/pdf.min.js';
    sc.onload = () => { try { globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'; res(globalThis.pdfjsLib); } catch (e) { rej(e); } }; sc.onerror = () => rej(new Error('pdf.js could not load')); document.head.appendChild(sc); });
  return pdfjsP;
}
async function pdfText(buf) {
  const lib = await loadPdfJs(), doc = await lib.getDocument({ data: buf }).promise; const lines = [];
  for (let p = 1; p <= Math.min(doc.numPages, 6); p++) { const tc = await (await doc.getPage(p)).getTextContent(); let row = [], y = null;
    for (const it of tc.items) { const yy = Math.round(it.transform[5]); if (y !== null && Math.abs(yy - y) > 3) { lines.push(row.join(' ').replace(/\s+/g, ' ').trim()); row = []; } y = yy; if (it.str.trim()) row.push(it.str.trim()); }
    lines.push(row.join(' ').replace(/\s+/g, ' ').trim()); }
  return lines.filter(Boolean);
}
function guessDs(lines, fname) {
  const find = re => { const i = lines.findIndex(x => re.test(x)); if (i < 0) return '';
    let v = lines[i].replace(re, '').replace(/^[\s:./-]+/, '').replace(/^(catalog(ue)? number|catalog no\.?)\s*:?/i, '').trim();
    if (!v || v.length < 2) v = (lines[i + 1] || '').trim(); return v.slice(0, 120); };
  const model = find(/^(ordering code( \/ catalog(ue)? number)?|catalog(ue)? number|model( no\.?| number)?|part (no\.?|number)|type)\s*[:.]?/i) || lines.find(x => /^[A-Z0-9][A-Z0-9\-\/]{4,}$/.test(x)) || '';
  const desc = find(/^(product description|description|short description)\s*[:.]?/i);
  const keep = lines.filter(x => /\d/.test(x) && /(V|A|kA|Hz|W|VA|kW|mm|°C|˚C|bar|µF|uF|rpm|%|IP\d)/.test(x) && x.length < 120 && !/^page \d/i.test(x));
  const specs = [...new Set(keep)].slice(0, 18).join('; ').slice(0, 600);
  return { item: (desc || fname.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ')).slice(0, 80), model: [model, desc].filter(Boolean).join(' - ').slice(0, 160) || fname, specs };
}
$('#compBody').addEventListener('change', async e => {
  if (e.target.id !== 'dsFile') return; const f = e.target.files && e.target.files[0]; if (!f) return;
  if (f.size > 25 * 1024 * 1024) { $('#compMsg').textContent = 'File too big (max 25 MB)'; return; }
  $('#compMsg').textContent = 'Reading ' + f.name + ' …';
  const buf = await f.arrayBuffer(), fid = 'ds_' + Date.now();
  try { await DSDB.put(fid, new Blob([buf], { type: f.type || 'application/octet-stream' })); } catch (err) { $('#compMsg').textContent = 'Could not store the file in this browser: ' + err.message; return; }
  let row = { item: f.name.replace(/\.[a-z0-9]+$/i, ''), model: '', specs: '', used: '' }, note = '';
  if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) {
    try { const lines = await pdfText(buf.slice(0)); if (lines.length) row = Object.assign(row, guessDs(lines, f.name)); else note = ' (no text in this PDF: scanned? type the specs)'; }
    catch (err) { note = ' (PDF text could not be read: ' + err.message + '; type the specs)'; }
  } else note = ' (photo: type the specs from the nameplate)';
  const { c } = compCollect(); (c._datasheets = c._datasheets || []).push(Object.assign(row, { fid, fname: f.name })); c._ds_user = 1; applyComp(c);
  $('#compMsg').textContent = 'Datasheet added at the end of the table' + note + '. Check it, set "Used in simulation", then change the matching parameter values below.';
  e.target.value = '';
});
$('#compBody').addEventListener('click', async e => {
  const t = e.target.closest('[data-dsopen]'); if (!t) return;
  try { const b = await DSDB.get(t.dataset.dsopen); if (!b) { $('#compMsg').textContent = 'File not found in this browser'; return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = t.dataset.fname; a.target = '_blank'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (err) { $('#compMsg').textContent = 'Could not open the file: ' + err.message; }
});
$('#compSave').onclick = () => compSaveNow();
$('#compDef').onclick = () => { applyComp(JSON.parse(JSON.stringify(COMP_DEF))); $('#compMsg').textContent = 'Default (assumed) values restored.'; };
$('#compCopy').onclick = async () => { try { await navigator.clipboard.writeText(JSON.stringify(COMP, null, 1)); $('#compMsg').textContent = 'JSON copied'; } catch (e) { $('#compMsg').textContent = 'Copy failed'; } };
$('#compPasteBtn').onclick = () => $('#pasteBox').classList.toggle('hidden');
$('#compImport').onclick = () => {
  try { const j = JSON.parse($('#compPaste').value); const c = JSON.parse(JSON.stringify(COMP_DEF));
    for (const d in c) if (j[d] && typeof c[d] === 'object') for (const k in c[d]) if (typeof c[d][k] === 'object' && j[d][k] && !isNaN(parseFloat(j[d][k].v))) { c[d][k].v = parseFloat(j[d][k].v); if (j[d][k].src) c[d][k].src = String(j[d][k].src).slice(0, 120); }
    applyComp(c); $('#compMsg').textContent = 'Imported'; $('#pasteBox').classList.add('hidden');
  } catch (e) { $('#compMsg').textContent = 'Invalid JSON: ' + e.message; }
};

// ---------------- firmware (uploads kept in this browser with IndexedDB)
const FWDB = {
  open() { return new Promise((res, rej) => { try { const r = indexedDB.open('rs2_fw', 1); r.onupgradeneeded = () => r.result.createObjectStore('fw'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }); },
  async op(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('fw', mode), st = tx.objectStore('fw'), r = fn(st); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }); },
  get(k) { return this.op('readonly', st => st.get(PANEL.fwKey + k)).catch(() => null); },
  put(k, v) { return this.op('readwrite', st => st.put(v, PANEL.fwKey + k)).catch(() => null); },
  del(k) { return this.op('readwrite', st => st.delete(PANEL.fwKey + k)).catch(() => null); },
};
const fwInfo = (img, need, f) => `${f.name} · ${(f.size / 1024).toFixed(0)} KB · all ${need.length} needed functions found (${need.join(', ')})` + (img.vars && img.vars.sys ? ` · debug info: ${Object.values(img.vars).reduce((n, l) => n + l.length, 0)} variables (Debug tab)` : ' · no debug info: Debug tab not available');
async function loadFw(which, name, buf, size, save) {
  const need = which === 'main' ? (BMC ? FwEmu.NEEDED.filter(n => n !== 'RemoteCmd_OnMessage') : FwEmu.NEEDED) : UiEmuMod.UI_NEEDED;
  const img = FwEmu.parseElf(buf, need); img.name = name.replace(/\.elf$/i, '');
  if (which === 'main') IMG = img; else { UIIMG = img; store.set(PANEL.uiKey, '1'); if ($('#uiEmuChk')) $('#uiEmuChk').checked = true; }
  if (save) { if (which === 'main') { const old = await FWDB.get('main'); if (old) await FWDB.put('main_prev', old); else await FWDB.del('main_prev'); } await FWDB.put(which, { name, buf, size, at: new Date().toISOString() }); }
  return fwInfo(img, need, { name, size });
}
async function restoreFw() {
  for (const which of ['main', 'ui']) {
    const r = await FWDB.get(which); if (!r) continue;
    try { const msg = await loadFw(which, r.name, r.buf, r.size, false); $(which === 'main' ? '#elfMsg' : '#uiMsg').textContent = 'Uploaded ' + new Date(r.at).toLocaleString() + ' · ' + msg; }
    catch (e) { await FWDB.del(which); }
  }
}
async function upFw(which) {
  const inp = $(which === 'main' ? '#elfFile' : '#uiFile'), msgEl = $(which === 'main' ? '#elfMsg' : '#uiMsg'), f = inp.files[0];
  if (!f) { msgEl.textContent = which === 'main' ? 'Choose the main board .elf first' : 'Choose the UI board .elf first'; return; }
  try { const msg = await loadFw(which, f.name, await f.arrayBuffer(), f.size, true); newSim(); msgEl.textContent = 'Running now · ' + msg + ' · kept in this browser'; SIM.ev(`${which === 'main' ? 'Main' : 'UI'} board firmware uploaded: ${f.name}`); if (which === 'main' && globalThis.Lab) Lab.onNewFirmware(); }
  catch (e) { msgEl.textContent = 'Not loaded: ' + e.message + (/Not found/.test(e.message) ? ' (the simulator needs these function names in the .elf)' : ''); }
}
$('#elfUp').onclick = () => upFw('main');
$('#elfFile').onchange = () => upFw('main');
$('#elfDef').onclick = async () => { IMG = DEFIMG; await FWDB.del('main'); newSim(); $('#elfMsg').textContent = 'Built-in ' + PANEL.mainName + ' (uploaded file removed)'; };

// ---------------- UI board
function setPower(v) { if (SIM.uiEmu) { if (SIM.ui.power !== v) SIM.pressButton(1); } else SIM.ui.power = v; }
document.querySelectorAll('.ub').forEach(b => b.onclick = () => {
  if (!SIM.uiEmu) { $('#uiStat').textContent = SIM.ui.emulate_ui ? 'Controller OFF: no supply to the UI board' : 'UI firmware is off (Firmware tab)'; return; }
  SIM.pressButton(+b.dataset.b, $('#uHold').checked ? 3500 : 300); b.classList.add('dn'); setTimeout(() => b.classList.remove('dn'), 200); renderUi();
});
function lcdCell(c, cg) {
  if (c < 8) { let r = ''; for (let y = 0; y < 8; y++) for (let x = 0; x < 5; x++) if (cg[c * 8 + y] & (16 >> x)) r += `<rect x="${x}" y="${y}" width=".9" height=".9"/>`; return `<svg class="cc" viewBox="0 0 5 8">${r}</svg>`; }
  return esc(c === 0xDF ? '°' : c === 0x7E ? '→' : c === 0x7F ? '←' : (c >= 32 && c < 127 ? String.fromCharCode(c) : '?'));
}
function renderUi() {
  const st = SIM.uiState(), lcd = $('#lcd');
  $('#wPowerRow').classList.toggle('hidden', !!SIM.ui.emulate_ui);
  if (!st) {
    lcd.className = 'lcd off'; lcd.innerHTML = Array(4).fill(' '.repeat(16)).join('\n');
    $('#uiStat').textContent = SIM.ui.emulate_ui ? 'UI board off (no supply to the controller)' : 'UI firmware off: the simulator writes registers 0/22';
    seg('wPower', SIM.ui.power, x => act(() => setPower(+x)), { 1: 'g', 0: 'r' });
  } else {
    lcd.className = 'lcd' + (st.disp ? '' : ' off');
    lcd.innerHTML = st.raw.map(l => l.map(c => lcdCell(c, st.cgram)).join('')).join('\n');
    $('#uiStat').textContent = st.halted ? st.halted : `Modbus queries ${st.q}${st.qerr ? ', errors ' + st.qerr : ''} · UI power ${SIM.ui.power ? 'ON' : 'OFF'} · page ${st.page}`;
  }
  seg('wMode', SIM.ui.mode_switch, x => act(() => SIM.ui.mode_switch = +x));
  if ($('#wBsw')) seg('wBsw', SIM.ui.board_sw !== 0 ? 1 : 0, x => act(() => SIM.ui.board_sw = +x), { 1: 'g', 0: 'r' });
}
$('#uiEmuChk').onchange = e => { store.set(PANEL.uiKey, e.target.checked ? '1' : '0'); newSim(); inspector(true); rerender(); };
$('#uiUp').onclick = () => upFw('ui');
$('#uiFile').onchange = () => upFw('ui');
$('#uiDef').onclick = async () => { UIIMG = DEFUI; await FWDB.del('ui'); newSim(); $('#uiMsg').textContent = 'Built-in ' + PANEL.uiName + ' (uploaded file removed)'; };


// ---------------- BMC panel: inspector entries + power chain
// inverter <-> compressor compatibility rows for the inspector (from SIM.cmp, computed in plant rules)
const clampT = v => isNaN(v) ? null : Math.max(-40, Math.min(100, v)); // manual sensor range -40 to 100 °C
function cmpRows(s) {
  const k = s.cmp; if (!k) return [];
  const r = [['Compressor start', k.okStart ? `OK ✓ (${k.needVA ? (k.surgeVA / k.needVA * 100 - 100).toFixed(0) + ' % margin' : ''})` : 'NOT COMPATIBLE ✗'], ['Start check', k.start]];
  if ('okStart2' in k) r.push(['Comp 2 start while comp 1 runs', k.okStart2 ? 'OK ✓' : 'NOT OK ✗ (run one compressor on battery)']);
  r.push(['Running check', ((k.okRun && k.okRunMax !== false) ? 'OK ✓ · ' : k.okRun ? 'MARGINAL ⚠ · ' : 'TOO SMALL ✗ · ') + k.run]);
  if (k.transfer) r.push(['Transfer time', (k.okTr ? 'OK ✓ · ' : 'TOO LONG ⚠ · ') + k.transfer]);
  if (k.input) r.push(['Mains input + charger', (k.okIn ? 'OK ✓ · ' : 'TOO HIGH ⚠ · ') + k.input]);
  return r;
}
function bmcIns() {
  const comp = n => ({ t: `Compressor ${n} (3-phase)`, ds: ['Compressor'], live: s => { const C = s.cp[n - 1]; return [['State', C.run ? 'RUNNING' : C.start_t !== null ? 'STARTING' : (s.t < C.ol_until ? 'OVERLOAD (cooling down)' : 'OFF')],
    ['Path', C.run ? ({ storage: 'milk evaporator → ice bank as condenser', air: 'air condenser (fan ' + n + ')', hot: 'NO condenser cooling', noflow: 'no valve open' }[s.mode[n - 1]] || '-') : '-'],
    ['Current per phase', (s.I[`Compressor ${n} (K${n}, per phase)`] || 0).toFixed(1) + ' A'], ['RLA / LRA', v('compressor', 'RLA') + ' / ' + v('compressor', 'LRA') + ' A'],
    ['Discharge temp', s.T[3 + n].toFixed(0) + ' °C'], ['High side', C.pd.toFixed(1) + ' bar'], ['Starts last hour', C.starts.length], ['Firmware wait', (s.fw.cw || [0, 0])[n - 1]]]; },
    ctl: () => fiChk(`comp${n}_locked`) + fiChk('low_gas'), bind: () => fiBind() });
  const kc = n => ({ t: `Compressor ${n} contactor K${n} (18 MNX)`, ds: ['K1.'], live: s => [[`R${n === 1 ? 1 : 3} (coil)`, s.relays[n === 1 ? 0 : 2] ? 'ON' : 'OFF'], ['Contacts', s.cp[n - 1].k ? 'closed' : 'open'], ['Coil VA pickup / hold', v('K' + n, 'coil_VA_inrush') + ' / ' + v('K' + n, 'coil_VA_hold')], ['AC-3 rating', v('K' + n, 'I_AC3') + ' A']],
    ctl: () => fiChk(`k${n}_coil_open`) + fiChk(`k${n}_welded`), bind: () => fiBind() });
  const ps = n => ({ t: `Pressure switch PS${n} (DI${n + 3}, compressor ${n})`, ds: ['PS'], live: s => [['Contact', s.di[n + 3] ? 'closed' : 'OPEN'], ['High side', s.cp[n - 1].pd.toFixed(1) + ' bar'], ['Cut-out / reset', v('plant', 'HP_cutout_bar') + ' / ' + v('plant', 'HP_reset_bar') + ' bar'], ['Firmware', `issue ${n} stops both compressors`]],
    ctl: () => diSel(n + 3) + fiChk(`ps${n}_stuck_open`), bind: () => { diBind(); fiBind(); } });
  const I = {
    mains: { t: 'Mains 3-phase R Y B N', ds: ['mains'], live: s => [['State', s.ui.mains_on ? 'ON' : 'OFF'], ['Phase / line voltage', s.ui.mains_V + ' / ' + Math.round(s.ui.mains_V * 1.732) + ' V'], ['R / Y / B now', (s.mainsPh || [0, 0, 0]).map(v => v > 0 ? Math.round(v) + ' V' : 'OFF').join(' / ')], ['Sequence', s.finj.phase_reversal ? 'REVERSED' : 'ok']],
      ctl: () => `<div class="row"><span class="lbl">Mains (all 3 phases)</span><span class="seg" id="iMains"><button data-v="1">ON</button><button data-v="0">OFF</button></span></div>
      ${['R (L1)', 'Y (L2)', 'B (L3)'].map((n, i) => `<div class="row"><span class="lbl">Phase ${n}</span><span class="seg" id="iPh${i}"><button data-v="1">ON</button><button data-v="0">OFF</button></span></div>`).join('')}
      <div class="row"><span class="lbl">Phase voltage <b id="iMVv">${SIM.ui.mains_V} V</b></span><input type="range" id="iMV" min="150" max="290" step="1" value="${SIM.ui.mains_V}"></div>` + fiChk('phase_loss') + fiChk('phase_reversal'),
      bind: () => { segOnce('iMains', SIM.ui.mains_on ? 1 : 0, x => act(() => SIM.ui.mains_on = x === '1')); [0, 1, 2].forEach(i => segOnce('iPh' + i, (SIM.ui.ph_on || [1, 1, 1])[i] ? 1 : 0, x => act(() => { SIM.ui.ph_on = (SIM.ui.ph_on || [1, 1, 1]).slice(); SIM.ui.ph_on[i] = +x; }))); $('#iMV').oninput = e => $('#iMVv').textContent = e.target.value + ' V'; $('#iMV').onchange = e => act(() => SIM.ui.mains_V = +e.target.value); fiBind(); } },
    k0: { t: 'Main contactor K0 (25 MNX)', ds: ['K0'], live: s => [['Coil (L3 via VPRD2M 15-18)', s.vprd_ok ? 'fed' : 'no supply'], ['Contacts', s.k0 ? 'closed → inverter input' : 'open'], ['Pickup / drop-out', v('K0', 'pickup_V') + ' / ' + v('K0', 'dropout_V') + ' V']] },
    vprd: { t: 'Selec VPRD2M phase protection', ds: ['vprd2m', 'VPRD2M'], live: s => [['Contacts 15-18 (K0 coil)', s.vprd_ok ? 'closed' : 'open'], ['Contacts 25-28 → DI1 + DI3', s.vprd_ok ? 'closed (OK)' : 'open (fault)'], ['UV / OV setting', v('vprd2m', 'UV_trip') + ' / ' + v('vprd2m', 'OV_trip') + ' V'], ['Trip / recovery / power-on delay', v('vprd2m', 'trip_delay') + ' / ' + v('vprd2m', 'recovery_delay') + ' / ' + v('vprd2m', 'power_on_delay') + ' s']],
      ctl: () => diSel(1) + diSel(3) + '<div class="mute">Drawing check item 4: 25/28 and 15/18 were read from crossing lines - verify on the panel.</div>', bind: () => diBind() },
    inv: { t: 'External inverter (3-phase output)', ds: ['inverter'], live: s => [...cmpRows(s), ['Source', s.src], ['Output phases', s.Vph.map(x => x.toFixed(0)).join(' / ') + ' V'], ['Load', (s.Iph.reduce((a, b) => a + b, 0) * s.VL).toFixed(0) + ' VA'], ['Rating / surge', v('inverter', 'P_rated') + ' / ' + v('inverter', 'P_surge') + ' VA (assumed)']],
      ctl: () => fiChk('inverter_fail'), bind: () => fiBind() },
    q2: { t: 'MCB 25A 4-pole', ds: ['Q2.'], live: s => [['State', s.q2.tripped ? 'TRIPPED' : 'closed'], ['Phase currents L1 / L2 / L3', s.Iph.map(x => x.toFixed(1)).join(' / ') + ' A'], ['Instant trip at', (v('Q25', 'In') * v('Q25', 'curve_mult')) + ' A'], ['Why', s.q2.why || '-']], ctl: () => `<button class="btn sm" id="iRst">Reset MCB</button>`, bind: () => $('#iRst').onclick = () => { SIM.resetBreakers(); rerender(); } },
    mcb5: { t: 'MCB 5A with aux contact → DI2', ds: ['mcb5'], live: s => [['Aux contact → DI2', s.di[2] ? 'closed' : 'OPEN'], ['Effect in firmware', 'DI2 open: no Cooling (ice bank), only D_Cooling'], ['Protects', 'not shown in the drawing - confirm']],
      ctl: () => fiChk('mcb5_trip') + diSel(2), bind: () => { fiBind(); diBind(); } },
    k1: kc(1), k2: kc(2), comp1: comp(1), comp2: comp(2), ps1: ps(1), ps2: ps(2),
    p1: { t: P_LBL(), ds: ['Pressure'], live: s => [['Reading', s.press[1] === null ? 'absent' : s.press[1].toFixed(2) + ' bar'], ['Loop', '2-wire 4-20 mA from V+ 12 V into A/0']],
      ctl: () => `<div class="row"><input class="num" id="iPv" type="number" step="0.5" placeholder="bar" value="${SIM.force_p[1] ?? ''}"><button class="btn sm" id="iPset">Set</button><button class="btn gh sm" id="iPauto">Auto</button></div>` + fiChk('p1_wire_open'),
      bind: () => { $('#iPset').onclick = () => act(() => SIM.force_p[1] = $('#iPv').value === '' ? null : +$('#iPv').value); $('#iPauto').onclick = () => { act(() => SIM.force_p[1] = null); $('#iPv').value = ''; }; fiBind(); } },
    bsw: { t: 'Main board power switch SW1 (SPDT after D801, feeds +12V to the whole board)', ds: [], live: s => [['Switch', s.ui.board_sw !== 0 ? 'ON' : 'OFF'], ['12 V converter', s.conv_ok ? 'OK' : 'no output'], ['Main + UI board', s.ctrl_on ? 'running' : 'off'], ['Note', 'UI board is fed from the main board +5V (DB9), so it goes off too']],
      ctl: () => `<div class="row"><span class="lbl">SW1</span><span class="seg" id="iBsw"><button data-v="1">ON</button><button data-v="0">OFF</button></span></div>`, bind: () => segOnce('iBsw', SIM.ui.board_sw !== 0 ? 1 : 0, x => act(() => SIM.ui.board_sw = +x)) },
    hlk: { t: 'AC-DC converter 230 V AC → 12 V DC', ds: ['ctrl_supply'], live: s => [['Output', s.ctrl_on ? '12 V' : 'OFF'], ['12 V load', s.I12.toFixed(2) + ' A of ' + v('ctrl_supply', 'I_max') + ' A'], ['Input (AC IN / N eu)', s.VL.toFixed(0) + ' V'], ['12V terminal', 'tied to V+ → firmware DC1 reads the control supply']],
      ctl: () => fiChk('hlk_fail'), bind: () => fiBind() },
    acin: { t: 'Controller AC IN (L1 after MCB 25A)', ds: [], live: s => [['L1', s.VL.toFixed(0) + ' V'], ['Current through board relays', s.acin_I.toFixed(2) + ' A'], ['Own fuse', 'none in drawing']] },
    agit: { t: 'Agitator motor (CO IN, R9)', ds: ['agitator'], live: s => [['R9 (CO)', s.relays[8] ? 'ON' : 'OFF'], ['AGT switch', s.ui.agt_switch ? 'manual ON' : 'off'], ['Running', s.agit_on ? 'yes' : 'no'], ['Current', (Object.entries(s.I).filter(([k]) => k.includes('Agitator')).reduce((a, [, x]) => a + x, 0)).toFixed(2) + ' A']],
      ctl: () => fiChk('agitator_fail'), bind: () => fiBind() },
    agtsw: { t: 'AGT switch (manual agitator, bridges CO IN–CO Out)', ds: [], live: s => [['Switch', s.ui.agt_switch ? 'ON' : 'off']],
      ctl: () => `<div class="row"><span class="lbl">AGT switch</span><span class="seg" id="iAgt"><button data-v="0">Off</button><button data-v="1">On</button></span></div>`, bind: () => segOnce('iAgt', SIM.ui.agt_switch ? 1 : 0, x => act(() => SIM.ui.agt_switch = +x)) },
  };
  [['k1coil', 1, 'K1 coil (R1)', 'k1_coil_open'], ['fan1', 2, 'Condenser fan 1 (R2)', 'fan1_fail'], ['k2coil', 3, 'K2 coil (R3)', 'k2_coil_open'], ['fan2', 4, 'Condenser fan 2 (R4)', 'fan2_fail'],
    ['sv5', 5, 'SV5 (R5) - charging path', null], ['sv6', 6, 'SV6 (R6) - Cooling path (ice bank condenser)', 'sv6_stuck'], ['sv7', 7, 'SV7 (R7) - charging path', null], ['sv8', 8, 'SV8 (R8) - D_Cooling path (air condenser)', 'sv8_stuck']].forEach(([k, r, t, f]) =>
    I[k] = { t, ds: k.startsWith('fan') ? ['cond_fan'] : k.startsWith('sv') ? ['sv.'] : ['K1.'], live: s => [['Relay R' + r, s.relays[r - 1] ? 'ON' : 'OFF'], ['Current', (s.relay_I[r] || 0).toFixed(2) + ' A of ' + v('board_relay', 'I_contact_max') + ' A']], ctl: () => f ? fiChk(f) : '', bind: () => fiBind() });
  return I;
}
function P_LBL() { return 'Pressure sensor (A/0)'; }
function bmcChain(s, N, A) {
  const u = s.ui, fi = s.finj, inv = s.src.startsWith('mains') ? 'mains through' : s.src.startsWith('inverter') ? 'ON BATTERY' : 'OFF';
  $('#chain').innerHTML = [N('Mains 3φ', u.mains_on ? ((s.mainsPh || []).some(v => !v) ? 'phase ' + (s.mainsPh || []).map((v, i) => v ? '' : 'RYB'[i]).join('') + ' off' : u.mains_V + ' V') : 'OFF', u.mains_on && !(s.mainsPh || []).some(v => !v) && !fi.phase_reversal ? 'ok' : 'bad'), A,
    N('VPRD2M', s.vprd_ok ? 'OK' : 'TRIP', s.vprd_ok ? 'ok' : 'bad'), A, N('K0', s.k0 ? 'closed' : 'open', s.k0 ? 'ok' : 'wr'), A,
    N('Inverter', inv, inv === 'OFF' ? 'bad' : inv === 'ON BATTERY' ? 'wr' : 'ok'), A, N('MCB 25A', s.q2.tripped ? 'TRIPPED' : 'closed', s.q2.tripped ? 'bad' : 'ok'), A,
    N('L1 / L2 / L3', s.Vph.map(x => x.toFixed(0)).join(' / ') + ' V', s.VL < 150 ? 'bad' : s.VL < 196 ? 'wr' : 'ok'),
    '<div style="flex-basis:100%"></div>', N('DI1 / DI3', s.di[1] ? 'closed' : 'open', s.di[1] ? 'ok' : 'wr'), N('MCB 5A → DI2', s.di[2] ? 'closed' : 'OPEN', s.di[2] ? 'ok' : 'bad'),
    N('12 V supply', s.ctrl_on ? s.I12.toFixed(2) + ' A' : 'OFF', s.ctrl_on ? 'ok' : 'bad'), N('PS1 → DI4', s.di[4] ? 'closed' : 'OPEN', s.di[4] ? 'ok' : 'bad'), N('PS2 → DI5', s.di[5] ? 'closed' : 'OPEN', s.di[5] ? 'ok' : 'bad'),
    N('Phase currents', s.Iph.map(x => x.toFixed(1)).join(' / ') + ' A')].join('');
  const cs = i => { const C = s.cp[i]; return C.run ? 'RUNNING' : C.start_t !== null ? 'STARTING' : (s.t < C.ol_until ? 'OVERLOAD' : 'OFF'); };
  const md = i => ({ storage: '→ ice bank', air: 'air cond', hot: 'NO COND', noflow: 'NO FLOW' }[s.mode[i]] || '');
  $('#loads').innerHTML = [0, 1].map(i => N(`Comp ${i + 1}`, cs(i) + (md(i) ? ' · ' + md(i) : ''), cs(i) === 'RUNNING' ? (['hot', 'noflow'].includes(s.mode[i]) ? 'bad' : 'ok') : cs(i) === 'OVERLOAD' ? 'bad' : cs(i) === 'STARTING' ? 'wr' : '')).join('') +
    N('Fan 1', s.relays[1] ? (fi.fan1_fail ? 'FAILED' : 'on') : 'off', s.relays[1] ? (fi.fan1_fail ? 'bad' : 'ok') : '') + N('Fan 2', s.relays[3] ? (fi.fan2_fail ? 'FAILED' : 'on') : 'off', s.relays[3] ? (fi.fan2_fail ? 'bad' : 'ok') : '') +
    (() => { const agI = Object.entries(s.I).filter(([k]) => k.includes('Agitator')).reduce((a, [, x]) => a + x, 0), cmd = s.relays[8] || u.agt_switch, by = s.relays[8] && u.agt_switch ? 'R9 + AGT sw' : s.relays[8] ? 'R9' : 'AGT sw';
      return N('Agitator', s.agit_on ? `ON · ${by} · ${agI.toFixed(1)} A` : (fi.agitator_fail && cmd ? `FAILED · ${by} ON` : 'OFF'), s.agit_on ? 'ok' : (fi.agitator_fail && cmd ? 'bad' : '')); })() + N('Milk', `${s.T[1].toFixed(1)} °C`, s.T[1] <= 4 ? 'ok' : s.T[1] > 10 ? 'wr' : '');
}
// ---------------- wiring view
function dsFor(keys) {
  const ds = (COMP._datasheets || []).filter(d => keys.some(k => d.used.includes(k)));
  const pend = (COMP._pending || []).filter(p => keys.some(k => p.toLowerCase().includes(k.toLowerCase())));
  return ds.map(d => `<div class="ds"><b>Datasheet: ${esc(d.model)}</b><br>${esc(d.specs)}</div>`).join('') +
    pend.map(p => `<div class="ds" style="background:var(--wrbg)"><b>Datasheet missing:</b> ${esc(p)} - assumed values for now</div>`).join('');
}
const v = (d, k) => COMP[d] && COMP[d][k] ? COMP[d][k].v : '';
const INS = BMC ? bmcIns() : {
  mains: { t: 'Mains supply', ds: ['mains', 'Q1 32'], live: s => [['State', s.ui.mains_on ? 'ON' : 'OFF'], ['Voltage', s.ui.mains_V + ' V'], ['K0 / DI1', s.k0 ? 'closed' : 'open']],
    ctl: () => `<div class="row"><span class="lbl">Mains</span><span class="seg" id="iMains"><button data-v="1">ON</button><button data-v="0">OFF</button></span></div>
      <div class="row"><span class="lbl">Voltage <b id="iMVv">${SIM.ui.mains_V} V</b></span><input type="range" id="iMV" min="150" max="270" step="1" value="${SIM.ui.mains_V}"></div>`,
    bind: () => { segOnce('iMains', SIM.ui.mains_on ? 1 : 0, x => act(() => SIM.ui.mains_on = x === '1')); $('#iMV').oninput = e => $('#iMVv').textContent = e.target.value + ' V'; $('#iMV').onchange = e => act(() => SIM.ui.mains_V = +e.target.value); } },
  q1: { t: 'MCB Q1 BB20400C 40 A C curve (2 pole)', ds: ['MCB Q1'], live: s => [['State', s.q1.tripped ? 'TRIPPED' : 'closed'], ['Why', s.q1.why || '-']], ctl: () => `<button class="btn sm" id="iRst">Reset MCB</button>`, bind: () => $('#iRst').onclick = () => { SIM.resetBreakers(); rerender(); } },
  q2: { t: 'MCB Q2 25 A, C curve', ds: ['Q2.'], live: s => [['State', s.q2.tripped ? 'TRIPPED' : 'closed'], ['Current', tot(s).toFixed(2) + ' A'], ['Instant trip at', (v('Q2', 'In') * v('Q2', 'curve_mult')) + ' A'], ['Why', s.q2.why || '-']], ctl: () => `<button class="btn sm" id="iRst">Reset MCB</button>`, bind: () => $('#iRst').onclick = () => { SIM.resetBreakers(); rerender(); } },
  inv: { t: 'Inverter UPS JM SW 8000+ (MTK34I8KS)', ds: ['inverter'], live: s => [...cmpRows(s), ['Source', s.src], ['L bus', s.VL.toFixed(0) + ' V'], ['Load', (s.VL * tot(s)).toFixed(0) + ' VA'], ['Rating / surge', v('inverter', 'P_rated') + ' VA (' + v('inverter', 'P_W') + ' W) / ' + v('inverter', 'P_surge') + ' VA (surge assumed)'], ['Output current', (tot(s)).toFixed(1) + ' / ' + v('inverter', 'I_out') + ' A'], ['Battery current', s.I_batt.toFixed(1) + ' A']],
    ctl: () => fiChk('inverter_fail'), bind: () => fiBind() },
  k0: { t: 'Contactor K0 (12 MNX)', ds: ['K0', 'K0 12'], live: s => [['Coil', s.ui.mains_on ? 'mains ' + s.ui.mains_V + ' V' : 'no supply'], ['Contact L1-T1 → DI1', s.k0 ? 'closed' : 'open'], ['Pickup / drop-out', v('K0', 'pickup_V') + ' / ' + v('K0', 'dropout_V') + ' V']],
    ctl: () => diSel(1) + fiChk('di1_chatter'), bind: () => { diBind(); fiBind(); } },
  vprd: { t: 'Selec VPRD2M (voltage protection)', ds: ['vprd2m', 'VPRD2M'], live: s => [['Contact 15-18 → DI3', s.vprd_ok ? 'closed (OK)' : 'open (TRIP)'], ['L bus', s.VL.toFixed(0) + ' V'], ['UV / OV setting', v('vprd2m', 'UV_trip') + ' / ' + v('vprd2m', 'OV_trip') + ' V'], ['Trip / recovery / power-on delay', v('vprd2m', 'trip_delay') + ' / ' + v('vprd2m', 'recovery_delay') + ' / ' + v('vprd2m', 'power_on_delay') + ' s'], ['Mode', v('vprd2m', 'single_phase_mode') >= 1 ? '1-phase 2-wire' : '3-phase (trips!)']],
    ctl: () => diSel(3) + `<div class="mute">Settings: Components tab → VPRD2M</div>`, bind: () => diBind() },
  k1: { t: 'Compressor contactor K1 (MNX)', ds: ['K1.'], live: s => [['R1 (coil)', s.relays[0] ? 'ON' : 'OFF'], ['Contacts', s.k1 ? 'closed' : 'open'], ['Coil VA pickup / hold', v('K1', 'coil_VA_inrush') + ' / ' + v('K1', 'coil_VA_hold')], ['Pickup / drop-out', v('K1', 'pickup_V') + ' / ' + v('K1', 'dropout_V') + ' V'], ['AC-3 rating', v('K1', 'I_AC3') + ' A']],
    ctl: () => fiChk('k1_coil_open') + fiChk('k1_welded'), bind: () => fiBind() },
  k1coil: null,
  comp: { t: 'Compressor 1', ds: ['Compressor'], live: s => [['State', s.comp_run ? 'RUNNING' : s.comp_start_t !== null ? 'STARTING' : 'OFF'], ['Current', ((s.I['Compressor (K1 contacts)'] || 0)).toFixed(1) + ' A'], ['RLA / LRA', v('compressor', 'RLA') + ' / ' + v('compressor', 'LRA') + ' A'], ['Starts last hour', s.comp_starts.length], ['Last off time', s.last_off > 1e8 ? '-' : s.last_off.toFixed(0) + ' s'], ['Min off needed', v('compressor', 'min_off_time') + ' s'], ['High / low side', s.P[1].toFixed(1) + ' / ' + s.P[2].toFixed(1) + ' bar']],
    ctl: () => fiChk('comp_locked'), bind: () => fiBind() },
  cap: { t: 'Run capacitor 40 µF', ds: ['Run capacitor'], live: s => [['Between', 'R and S'], ['Energised', s.k1 && s.VL > 0 ? 'yes' : 'no']] },
  ps1: { t: 'Pressure switch PS1 (DI4)', ds: ['PS1'], live: s => [['Contact', s.di[4] ? 'closed' : 'OPEN'], ['High side', s.P[1].toFixed(1) + ' bar'], ['Cut-out / reset', v('plant', 'HP_cutout_bar') + ' / ' + v('plant', 'HP_reset_bar') + ' bar']],
    ctl: () => diSel(4) + fiChk('ps1_stuck_open'), bind: () => { diBind(); fiBind(); } },
  door: { t: 'Door switch (DI5)', ds: ['Door'], live: s => [['Door', s.ui.door_open ? 'OPEN' : 'closed'], ['DI5', s.di[5] ? 'closed' : 'open']],
    ctl: () => `<div class="row"><span class="lbl">Door</span><span class="seg" id="iDoor"><button data-v="0">Closed</button><button data-v="1">Open</button></span></div>` + diSel(5),
    bind: () => { segOnce('iDoor', SIM.ui.door_open ? 1 : 0, x => act(() => SIM.ui.door_open = x === '1')); diBind(); } },
  car: { t: 'Car battery 12 V (12V terminal)', ds: ['car'], live: s => [['Voltage', s.ui.car_V.toFixed(1) + ' V'], ['Firmware DCVal1', (s.setpoints().DCVal1 ?? '-') + ' V']],
    ctl: () => `<div class="row"><span class="lbl">Voltage</span><input class="num" id="iCar" type="number" step="0.1" value="${SIM.ui.car_V}"></div>`, bind: () => $('#iCar').onchange = e => act(() => SIM.ui.car_V = +e.target.value) },
  li: { t: 'Battery → 72V terminal (voltage sense)', ds: ['dc_sense', 'Li battery'], live: s => { const se = s.sense || {}; const sp = s.setpoints(); const ok = Math.abs(se.errPct ?? 0) <= 0.5;
      const rows = [
      ['Battery system', se.prop ? `${se.sys} V via 72V terminal (proportional)` : (s.ui.batt_sys != 72 ? `${s.ui.batt_sys} V - external resistor OFF!` : '72 V (direct)')],
      ['Battery open-circuit', s.ui.li_V_ocv.toFixed(1) + ' V'], ['Battery charge', s.li_soc != null ? s.li_soc.toFixed(1) + ' %' : '-'], ['Battery terminal', s.li_V.toFixed(1) + ' V'], ['Battery current', (s.I_batt >= 0 ? s.I_batt.toFixed(1) + ' A out' : (-s.I_batt).toFixed(1) + ' A in (charging)')],
      ['72V terminal', s.ui.ext72 ? `External ${s.ui.ext72_k} k in series${se.rshort ? ' (SHORTED)' : se.ropen ? ' (OPEN)' : ''}` : 'Normal (direct)'],
      ['Divider', `${se.top} k / ${se.bot} k`], ['ADC pin', (se.open ?? 0).toFixed(3) + ' V' + (se.sat ? ' (SATURATED)' : '')], ['ADC raw', se.raw72 + ' / 4095']];
      if (se.prop) rows.push(
        ['Firmware reads (72 V scale)', (se.fw72 ?? 0).toFixed(2) + ' V'],
        [`Dashboard = fw × ${se.sys}/72`, (se.actualFromFw ?? 0).toFixed(2) + ' V' + (ok ? '  ✓' : '  ✗') + ` (error ${(se.errPct ?? 0).toFixed(2)} %)`],
        ['Scale: fitted / used', (se.kReal ?? 0).toFixed(4) + ' / ' + (se.kNom ?? 0).toFixed(4)], ['Ideal resistor', (se.rIdeal ?? 0).toFixed(1) + ' k (= 340k × (k − 1))'],
        ['Max readable (ADC full)', (se.vmaxRead ?? 0).toFixed(0) + ' V'],
        ['Low-battery trip (DCVal2 ' + (sp.DCVal2 ?? '-') + ')', se.lowTrip != null ? se.lowTrip.toFixed(1) + ' V real' : '-']);
      else rows.push(
        ['Firmware reads', (se.fw72 ?? 0).toFixed(1) + ' V' + (Math.abs((se.fw72 ?? 0) - s.li_V) > 0.5 ? '  ✗ wrong' : '  ✓')], ['Max readable', (se.vmaxRead ?? 0).toFixed(0) + ' V (firmware max ' + (se.fwMax ?? 0).toFixed(0) + ' V)'],
        ['Factor needed / in firmware', (se.needFactor ?? 0).toFixed(2) + ' / ' + se.fwFactor], ['Rext for 134 V (pin at 90 %)', (se.rextFor134 ?? 0).toFixed(0) + ' k'],
        ['Firmware DCVal2', (sp.DCVal2 ?? '-') + ' V']);
      rows.push(['Battery current / power', (se.I_mA ?? 0).toFixed(3) + ' mA / ' + (se.P_mW ?? 0).toFixed(1) + ' mW'],
        ['Power in resistor', ((se.I_mA ?? 0) ** 2 * (se.ext || 0)).toFixed(1) + ' mW'],
        ['ADC source impedance', (se.zsrc ?? 0).toFixed(2) + ' k'], ['Protection diode current', (se.inj ?? 0).toFixed(3) + ' mA']);
      return rows; },
    ctl: () => `<div class="row"><span class="lbl">Battery system</span><span class="seg" id="iSys"><button data-v="72">72 V</button><button data-v="120">120 V (+226k)</button></span></div>
      <div class="row"><span class="lbl">Open-circuit <b id="iLiv">${SIM.ui.li_V_ocv} V</b></span><input type="range" id="iLi" min="0" max="200" step="0.5" value="${SIM.ui.li_V_ocv}"></div>
      <div class="row"><span class="lbl">Quick</span><span class="seg" id="iLiQ"><button data-v="82.8">Full 82.8</button><button data-v="79">50 % 79.0</button><button data-v="77.3">20 % 77.3</button><button data-v="67.2">Low 67.2</button><button data-v="60">Empty 60</button><button data-v="120">120 V test</button></span></div>
      <div class="row"><span class="lbl">72V terminal</span><span class="seg" id="iExt"><button data-v="0">Normal</button><button data-v="1">External resistor</button></span></div>
      <div class="row"><span class="lbl">External resistor</span><input class="num" id="iRext" type="number" min="0" step="0.1" value="${SIM.ui.ext72_k}"> <span class="mute">kΩ</span></div>
      ${fiChk('rext_short')}${fiChk('rext_open')}
      <div class="row"><span class="lbl">Firmware factor (test patch)</span><input class="num" id="iFac" type="number" step="0.01" value="${COMP.dc_sense.fw_factor_72.v}"><button class="btn gh sm" id="iFacAuto">= needed</button></div>
      <div class="mute">120 V mode: firmware stays at factor 34 (unchanged), it shows the battery on the 72 V scale; dashboard/server multiplies by 120/72. Factor 34 = real P2C34; changing it patches the firmware running in the simulator (test only).</div>`,
    bind: () => {
      $('#iLi').oninput = e => $('#iLiv').textContent = e.target.value + ' V'; $('#iLi').onchange = e => act(() => SIM.ui.li_V_ocv = +e.target.value);
      segOnce('iSys', SIM.ui.batt_sys || 72, x => act(() => { SIM.ui.batt_sys = +x; if (+x === 120) { SIM.ui.ext72 = true; SIM.ui.ext72_k = 226; SIM.ui.li_V_ocv = 120; } else { SIM.ui.ext72 = false; SIM.ui.li_V_ocv = 80.4; }
        if (COMP.dc_sense.fw_factor_72.v !== 34) { COMP.dc_sense.fw_factor_72.v = 34; store.set(PANEL.compKey, JSON.stringify(COMP)); SIM.comp = COMP; } SIM.ev(`Battery system ${x} V` + (+x === 120 ? ': 226k in series with the 72V terminal, firmware factor 34' : '')); }));
      segOnce('iLiQ', '', x => act(() => SIM.ui.li_V_ocv = +x));
      segOnce('iExt', SIM.ui.ext72 ? 1 : 0, x => act(() => SIM.ui.ext72 = x === '1'));
      $('#iRext').onchange = e => act(() => SIM.ui.ext72_k = Math.max(0, +e.target.value || 0));
      fiBind();
      const setF = f => { COMP.dc_sense.fw_factor_72.v = +(+f).toFixed(3); store.set(PANEL.compKey, JSON.stringify(COMP)); SIM.comp = COMP; $('#iFac').value = COMP.dc_sense.fw_factor_72.v; SIM.ev('Firmware 72 V factor set to ' + COMP.dc_sense.fw_factor_72.v); rerender(); };
      $('#iFac').onchange = e => setF(e.target.value); $('#iFacAuto').onclick = () => setF(SIM.sense.needFactor);
    } },
  bsw: { t: 'Main board power switch SW1 (SPDT after D801, feeds +12V to the whole board)', ds: [], live: s => [['Switch', s.ui.board_sw !== 0 ? 'ON' : 'OFF'], ['12 V converter', s.conv_ok ? 'OK' : 'no output'], ['Main + UI board', s.ctrl_on ? 'running' : 'off'], ['Note', 'UI board is fed from the main board +5V (DB9), so it goes off too']],
      ctl: () => `<div class="row"><span class="lbl">SW1</span><span class="seg" id="iBsw"><button data-v="1">ON</button><button data-v="0">OFF</button></span></div>`, bind: () => segOnce('iBsw', SIM.ui.board_sw !== 0 ? 1 : 0, x => act(() => SIM.ui.board_sw = +x)) },
  hlk: { t: 'Control supply HLK-40M12 ("DC-AC")', ds: ['ctrl_supply'], live: s => [['Output', s.ctrl_on ? '12 V' : 'OFF'], ['12 V load', s.I12.toFixed(2) + ' A of ' + v('ctrl_supply', 'I_max') + ' A'], ['Input', s.VL.toFixed(0) + ' V (range ' + v('ctrl_supply', 'V_in_min') + '-' + v('ctrl_supply', 'V_in_max') + ' V)'], ['Feeds', 'Controller V+, pressure sensors']] },
  acin: { t: 'Controller AC IN', ds: [], live: s => [['L bus', s.VL.toFixed(0) + ' V'], ['Current through board relays', s.acin_I.toFixed(2) + ' A'], ['Fuse', v('board_relay', 'ac_in_fused') >= 1 ? 'fitted' : 'NONE (W2)']] },
};
const tot = s => Object.values(s.I).reduce((a, b) => a + b, 0);
[['t1', 1], ['t2', 2], ['t3', 3], ['t4', 4], ['t5', 5]].forEach(([k, i]) => INS[k] = { t: Plant.T_NAME[i], ds: ['Temperature'], live: s => [['Reading', s.temps[i] <= -900 ? 'FAIL (-999)' : s.temps[i] + ' °C'], ['Mode', s.force_t[i] !== null ? 'forced' : (s.ui.physics ? 'physics model' : 'fixed')]],
  ctl: () => { const f = SIM.force_t[i], cur = f !== null && f > -900 ? f : (SIM.temps[i] > -900 ? +SIM.temps[i] : 25);
    return `<div class="row"><button class="btn gh sm" id="iTm" title="−1 °C">−</button><input type="range" id="iTr" min="-40" max="100" step="0.5" value="${cur}" style="flex:1;min-width:120px"><button class="btn gh sm" id="iTp" title="+1 °C">+</button></div>
    <div class="row"><input class="num" id="iTv" type="number" min="-40" max="100" step="0.5" placeholder="°C" value="${f ?? ''}"><button class="btn sm" id="iTset">Set</button><button class="btn gh sm" id="iTfail">Fail</button><button class="btn gh sm" id="iTauto">Auto</button><span class="mute">-40 to 100 °C</span></div>`; },
  bind: () => {
    const put = v => { v = clampT(v); $('#iTv').value = v; $('#iTr').value = v; act(() => SIM.force_t[i] = v); };
    const base = () => { const f = SIM.force_t[i]; return f !== null && f > -900 ? f : (SIM.temps[i] > -900 ? +SIM.temps[i] : 25); };
    $('#iTr').oninput = () => { $('#iTv').value = $('#iTr').value; SIM.force_t[i] = clampT(+$('#iTr').value); };
    $('#iTr').onchange = () => put(+$('#iTr').value);
    $('#iTm').onclick = () => put(Math.round((base() - 1) * 10) / 10); $('#iTp').onclick = () => put(Math.round((base() + 1) * 10) / 10);
    $('#iTset').onclick = () => $('#iTv').value === '' ? act(() => SIM.force_t[i] = null) : put(+$('#iTv').value);
    $('#iTv').onkeydown = e => { if (e.key === 'Enter') $('#iTset').click(); };
    $('#iTfail').onclick = () => act(() => SIM.force_t[i] = -999); $('#iTauto').onclick = () => { act(() => SIM.force_t[i] = null); $('#iTv').value = ''; }; } });
(BMC ? [] : [['p1', 1, 'high side (assumed)'], ['p2', 2, 'low side (assumed)']]).forEach(([k, i, nm]) => INS[k] = { t: `Pressure sensor ${i} - ${nm}`, ds: ['Pressure sensors'], live: s => [['Reading', s.press[i] === null ? 'absent' : s.press[i].toFixed(2) + ' bar'], ['Loop', '4-20 mA from V+ 12 V, 24.3 Ω shunt']],
  ctl: () => `<div class="row"><input class="num" id="iPv" type="number" step="0.5" placeholder="bar" value="${SIM.force_p[i] ?? ''}"><button class="btn sm" id="iPset">Set</button><button class="btn gh sm" id="iPauto">Auto</button></div>`,
  bind: () => { $('#iPset').onclick = () => act(() => SIM.force_p[i] = $('#iPv').value === '' ? null : +$('#iPv').value); $('#iPauto').onclick = () => { act(() => SIM.force_p[i] = null); $('#iPv').value = ''; }; } });
[1, 2, 3, 4, 5, 6].forEach(i => { if (!INS['di' + i]) INS['di' + i] = { t: Plant.DI_NAME[i], ds: [], live: s => [['State', s.di[i] ? 'closed' : 'open']], ctl: () => diSel(i), bind: () => diBind() }; });
const LOADK = BMC ? {} : { k1coil: [1, 'K1 coil (R1)', ['K1.'], null], cond: [2, 'Condenser fan 1 (R2)', ['cond_fan'], 'cond_fan_fail'], evap: [3, 'Evaporator fan (R3)', ['evap_fan'], 'evap_fan_fail'], r4: [4, 'R4 - spare in drawing', [], null],
  sv5: [5, 'SV5 (R5)', ['sv.'], 'sv5_stuck'], sv6: [6, 'SV6 (R6)', ['sv.'], null], sv7: [7, 'SV7 (R7)', ['sv.'], null], sv8: [8, 'SV8 (R8)', ['sv.'], null], chg: [9, 'Chg relay (R9 / CO)', ['Chg relay'], null] };
Object.entries(LOADK).forEach(([k, [r, t, ds, fi]]) => INS[k] = { t, ds, live: s => [['Relay R' + r, s.relays[r - 1] ? 'ON' : 'OFF'], ['Current', (s.relay_I[r] || 0).toFixed(2) + ' A of ' + v('board_relay', 'I_contact_max') + ' A'], ...(k === 'chg' ? [['CO IN fed', v('board_relay', 'co_in_fed') >= 1 ? 'yes' : 'NO (W1)']] : []), ...(k === 'r4' ? [['Used by', 'firmware Defrost (F5)']] : [])],
  ctl: () => fi ? fiChk(fi) : '', bind: () => fiBind() });
function segOnce(id, val, cb) { const el = $('#' + id); el.querySelectorAll('button').forEach(b => { b.className = String(b.dataset.v) === String(val) ? 'on' : ''; b.onclick = () => { cb(b.dataset.v); inspector(true); }; }); }
function diSel(i) { const f = SIM.force_di[i]; return `<div class="row"><span class="lbl">DI${i}</span><select class="sm" data-idi="${i}"><option value="a"${f === null ? ' selected' : ''}>Auto (wiring)</option><option value="1"${f === true ? ' selected' : ''}>Force closed</option><option value="0"${f === false ? ' selected' : ''}>Force open</option></select></div>`; }
function diBind() { document.querySelectorAll('[data-idi]').forEach(x => x.onchange = () => act(() => SIM.force_di[x.dataset.idi] = x.value === 'a' ? null : x.value === '1')); }
function fiChk(k) { return `<label class="chk"><input type="checkbox" data-ifi="${k}"${SIM.finj[k] ? ' checked' : ''}> Fault: ${esc(Plant.FAULT_INJ[k])}</label>`; }
function fiBind() { document.querySelectorAll('[data-ifi]').forEach(x => x.onchange = () => act(() => SIM.finj[x.dataset.ifi] = x.checked)); }
function inspector(full) {
  const d = INS[SEL] || INS.mains;
  if (full) {
    $('#insHead').innerHTML = `<h3>${esc(d.t)}</h3>`;
    $('#insCtl').innerHTML = d.ctl ? d.ctl() : ''; if (d.bind) d.bind();
    $('#insDs').innerHTML = dsFor(d.ds || []);
  }
  $('#insLive').innerHTML = `<div class="kv">${d.live(SIM).map(([k, x]) => `<span class="mute">${esc(k)}</span><b>${esc(x)}</b>`).join('')}</div>`;
}
function renderWiring() {
  if (!SIM) return; header();
  const s = SIM, fw = s.fw;
  Wiring.update(s, SEL);
  $('#wScen').textContent = s.ctrl_on ? (Plant.SCEN[fw.scen] ?? fw.scen) : 'Controller OFF';
  $('#wScenT').className = 'tile ' + (!s.ctrl_on || fw.scen === 255 ? 'bad' : fw.scen ? 'ok' : '');
  $('#wIss').textContent = fw.issue ? fw.issue + ' · ' + (Plant.ISSUE[fw.issue] || '') : 'None';
  $('#wIssT').className = 'tile ' + (fw.issue ? 'bad' : 'ok');
  renderUi();
  $('#wInfo').textContent = BMC ? `Comp wait ${(fw.cw || [0, 0]).join(' / ')} · UI power ${fw.pwr ? 'ON' : 'OFF'} · ${s.src} · L1 ${s.VL.toFixed(0)} V · ${s.Iph[0].toFixed(1)} A` : `Comp wait ${fw.compwait} s · UI power ${fw.pwr ? 'ON' : 'OFF'} · L bus ${s.VL.toFixed(0)} V · ${tot(s).toFixed(1)} A`;
  inspector(false);
  const all = s.activeFaults(), a1 = all.filter(f => f.active), old = all.filter(f => !f.active);
  $('#wFaults').innerHTML = (a1.length ? a1.map(f => fh(f)).join('') : '<div class="mute">No faults right now.</div>') + (old.length ? `<details><summary class="mute">Earlier faults (${old.length})</summary>${old.map(f => fh(f, 1)).join('')}</details>` : '');
  const ev = $('#wEv'), bottom = ev.scrollTop + ev.clientHeight >= ev.scrollHeight - 20;
  ev.innerHTML = s.events.slice(-150).map(e => `<div class="${e.kind}">${hms(e.t)} ${esc(e.text)}</div>`).join(''); if (bottom) ev.scrollTop = ev.scrollHeight;
}
if ($('#wRemGo')) $('#wRemGo').onclick = () => { const m = $('#wRem').value; if (!m) return; $('#wInfo').textContent = 'Reply: ' + SIM.remote(`"c":"mode","v":"${m}"`); };

globalThis.APP = { get IMG() { return IMG; }, get DEFIMG() { return DEFIMG; }, get COMP() { return COMP; }, get SIM() { return SIM; },
  get running() { return running; }, set running(v) { running = !!v; header(); }, newSim, show, FWDB, PANEL, BMC, esc, hms };
boot();
}
