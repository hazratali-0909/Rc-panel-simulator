/* lab.js - Test lab tab: regression report (firmware A vs B), what-if firmware fixes, and your own test scenarios.
   Needs app.js (globalThis.APP), fixes.js (Fix) and scenarios*.js (Scen). */
(function () {
  'use strict';
  const A = globalThis.APP, $ = s => document.querySelector(s), esc = A.esc, hms = A.hms, P = Plant, BMC = A.BMC;
  const KEY = 'rs2_lab_' + A.PANEL.id, VER = 'lab2';
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
  let fixCfg = Object.assign({}, Fix.DEF, ls.get(KEY + '_fix', {})), fixLive = ls.get(KEY + '_fixlive', false), mine = ls.get(KEY + '_scen', []), auto = ls.get(KEY + '_auto', true);
  let editing = null, busy = false, cancel = false, lastCmp = null, prevImg = null, prevName = '';
  const FIXES = Object.entries(Fix.INFO).filter(([k, f]) => P.FIX_PANEL ? P.FIX_PANEL[k] : (!f.panel || f.panel === A.PANEL.id));
  if (P.FIX_PANEL) { for (const k of ['minoff', 'hyst', 'onecomp']) if (!P.FIX_PANEL[k]) fixCfg[k] = false; } else if (!BMC) fixCfg.onecomp = false; else fixCfg.hyst = false;

  /* ---------- actions a test step can do ---------- */
  const ONOFF = [[true, 'ON'], [false, 'OFF']], ONOFF1 = [[1, 'ON'], [0, 'OFF']];
  function catalog() {
    const c = [
      { k: 'ui.mains_on', t: 'Mains', o: ONOFF },
      { k: 'ui.mains_V', t: 'Mains voltage', n: 'V', def: 200 },
      { k: 'ui.mode_switch', t: 'Mode switch', o: [[1, 'Cooling'], [0, 'Charging']] },
      { k: 'ui.power', t: 'Unit power (UI)', o: ONOFF1 },
      { k: 'ui.board_sw', t: 'Main board switch SW1', o: ONOFF1 },
    ];
    if (BMC) { ['R (L1)', 'Y (L2)', 'B (L3)'].forEach((p, i) => c.push({ k: 'ui.ph_on.' + i, t: 'Mains phase ' + p, o: ONOFF1 })); c.push({ k: 'fill', t: 'Fill milk', n: 'L', def: 300 }); }
    else { c.push({ k: 'ui.door_open', t: 'Door', o: [[true, 'open'], [false, 'closed']] }, { k: 'ui.li_V_ocv', t: '72 V battery (open circuit)', n: 'V', def: 70 }, { k: 'remote', t: 'Remote command', s: '"c":"mode","v":"defrost","for":300' }); }
    for (const [i, n] of Object.entries(P.T_NAME)) c.push({ k: 'force_t.' + i, t: 'Sensor ' + n, tmp: 1 });
    for (const [k, n] of Object.entries(P.FAULT_INJ)) c.push({ k: 'finj.' + k, t: 'Fault: ' + n, o: [[true, 'starts'], [false, 'cleared']] });
    return c;
  }
  const CAT = P.CATALOG ? P.CATALOG() : catalog(), catOf = k => CAT.find(c => c.k === k);
  function stepLabel(st) {
    const c = catOf(st.k); if (!c) return st.k + ' = ' + st.v;
    if (c.o) { const o = c.o.find(x => x[0] === st.v); return c.t + ' ' + (o ? o[1] : st.v); }
    if (c.tmp) return c.t + ' ' + (st.v === null ? 'back to real value' : st.v <= -900 ? 'FAILS (open)' : '= ' + st.v + ' °C');
    if (c.n) return c.t + ' ' + st.v + ' ' + c.n;
    return c.t + ': ' + st.v;
  }
  function apply(s, k, v) {
    if (k === 'fill') return s.fillMilk && s.fillMilk(+v);
    if (k === 'remote') return s.remote(String(v));
    const p = k.split('.'); let o = s; for (let i = 0; i < p.length - 1; i++) o = o[p[i]]; o[p[p.length - 1]] = v;
  }
  const toScen = sp => ['my_' + sp.id, '★ ' + sp.name, [], sp.steps.slice().sort((a, b) => a.t - b.t).map(st => [st.t, s => apply(s, st.k, st.v), stepLabel(st)]), sp.dur];
  const myScenarios = () => mine.map(toScen);
  const saveMine = () => ls.set(KEY + '_scen', mine);

  /* ---------- hashing + result cache ---------- */
  function fnv(h, u8) { for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 16777619) >>> 0; } return h; }
  const strHash = s => fnv(2166136261, new TextEncoder().encode(s)).toString(36);
  function imgHash(img) { if (img._h) return img._h; let h = 2166136261; for (const s of img.segments) { h = fnv(h, new Uint8Array([s.addr & 255, s.addr >> 8 & 255, s.addr >> 16 & 255, s.addr >>> 24])); h = fnv(h, s.data); } return (img._h = h.toString(36)); }
  const compHash = () => strHash(JSON.stringify(Object.fromEntries(Object.entries(A.COMP).filter(([k]) => !k.startsWith('_')).map(([k, d]) => [k, Object.fromEntries(Object.entries(d).filter(([, f]) => f && typeof f === 'object').map(([p, f]) => [p, f.v]))]))));
  const scHash = sc => sc[0].startsWith('my_') ? strHash(JSON.stringify(mine.find(m => 'my_' + m.id === sc[0]) || sc[0])) : strHash(sc[0] + '|' + sc[1] + '|' + sc[4]);
  const mem = new Map();
  async function cached(key) { if (mem.has(key)) return mem.get(key); const r = await A.FWDB.get('res:' + key); if (r) mem.set(key, r); return r; }
  function store(key, r) { mem.set(key, r); A.FWDB.put('res:' + key, r); }

  /* ---------- runner ---------- */
  function runOne(img, sc, fixes, prog) {
    return new Promise((res, rej) => {
      let run; try { run = new Scen.ScenarioRun(img, A.COMP, sc, { fixes }); } catch (e) { rej(e); return; }
      const tick = () => {
        if (cancel) { rej(new Error('stopped')); return; }
        try { const end = performance.now() + 45; let f = 0; while (!run.done && performance.now() < end) f = run.advance(20); prog(f); if (run.done) res(run.result()); else setTimeout(tick, 0); }
        catch (e) { rej(e); }
      };
      tick();
    });
  }
  function scenList(which) {
    const b = Scen.SCENARIOS, m = myScenarios();
    return which === 'mine' ? m : which === 'builtin' ? b : b.concat(m);
  }
  /* run all conditions for config A and B (results are cached, so a config already run is instant) */
  async function compare(cfgA, cfgB, which) {
    if (busy) return; busy = true; cancel = false;
    const list = scenList(which), ch = compHash(), cfgs = [cfgA, cfgB], out = [[], []];
    if (!list.length) { state('No conditions to run: add one in "My test scenarios" first'); busy = false; return; }
    const jobs = []; for (let c = 0; c < 2; c++) for (let i = 0; i < list.length; i++) jobs.push([c, i]);
    let done = 0; const bar = $('#labBar');
    try {
      for (const [c, i] of jobs) {
        const cfg = cfgs[c], sc = list[i], fx = cfg.fixes ? Object.assign({}, fixCfg) : null;
        const key = [VER, A.PANEL.id, imgHash(cfg.img), ch, scHash(sc), fx ? Fix.label(fx) : '-'].join('|');
        let r = await cached(key);
        if (!r) { state(`Running ${c ? 'B' : 'A'}: ${sc[1]} (${done + 1}/${jobs.length})`); r = await runOne(cfg.img, sc, fx, f => bar.style.width = ((done + f) / jobs.length * 100) + '%'); store(key, r); }
        out[c][i] = r; done++; bar.style.width = (done / jobs.length * 100) + '%';
        if (c === 1) { lastCmp = build(cfgA, cfgB, list, out, i + 1); render(); }
      }
      state(`Done: ${list.length} conditions × 2 runs. Results are kept in this browser, so the same run is instant next time.`);
    } catch (e) { state(e.message === 'stopped' ? 'Stopped' : 'Error: ' + e.message); }
    busy = false;
  }
  const W = { FAIL: 3, WARN: 1 };
  function diff(a, b) {
    const fa = new Map(a.faults.filter(f => f.sev !== 'INFO').map(f => [f.title, f])), fb = new Map(b.faults.filter(f => f.sev !== 'INFO').map(f => [f.title, f]));
    const gone = [...fa.values()].filter(f => !fb.has(f.title)), added = [...fb.values()].filter(f => !fa.has(f.title));
    let score = gone.reduce((s, f) => s + W[f.sev], 0) - added.reduce((s, f) => s + W[f.sev], 0); const notes = [];
    gone.forEach(f => notes.push(['good', `Gone: ${f.sev} ${f.title}`])); added.forEach(f => notes.push(['bad', `New: ${f.sev} ${f.title} (at ${hms(f.first)})`]));
    const num = (k, txt) => { const x = a.stats[k] ?? 0, y = b.stats[k] ?? 0; if (y - x >= 3 && y >= x * 1.5) { score--; notes.push(['bad', `${txt} ${x} → ${y}`]); } else if (x - y >= 3 && x >= y * 1.5) { score++; notes.push(['good', `${txt} ${x} → ${y}`]); } else if (x !== y) notes.push(['', `${txt} ${x} → ${y}`]); };
    num('comp_starts', 'Compressor starts'); num('issue_changes', 'Firmware issue changes');
    if ((b.stats.ctrl_boots ?? 0) > (a.stats.ctrl_boots ?? 0)) { score -= 2; notes.push(['bad', `Controller reboots ${a.stats.ctrl_boots} → ${b.stats.ctrl_boots}`]); }
    const seq = x => [...new Set(x.scenarios.map(s => s[1]))].join(' → ');
    if (seq(a) !== seq(b)) notes.push(['', `Firmware steps: ${seq(a)}  ⇒  ${seq(b)}`]);
    const iss = x => [...new Set(x.issues.filter(i => !String(i[1]).startsWith('0 ')).map(i => i[1].trim()))].join(', ');
    if (iss(a) !== iss(b)) notes.push(['', `Issues: ${iss(a) || 'none'}  ⇒  ${iss(b) || 'none'}`]);
    const dT = b.stats.T1_end - a.stats.T1_end; if (Math.abs(dT) >= 1.5) notes.push(['', `${BMC ? 'Milk' : 'Room'} temperature at the end ${a.stats.T1_end} → ${b.stats.T1_end} °C`]);
    const fx = b.stats.fix; if (fx) { const n = Object.entries(fx).filter(([, v]) => v).map(([k, v]) => `${Fix.INFO[k].t} acted ${v}×`); if (n.length) notes.push(['', 'Fix layer: ' + n.join(', ')]); }
    const verdict = score > 0 ? 'better' : score < 0 ? 'worse' : notes.some(n => !n[1].startsWith('Fix layer')) ? 'changed' : 'same';
    return { verdict, notes };
  }
  function build(cfgA, cfgB, list, out, n) {
    const rows = []; for (let i = 0; i < n; i++) { const a = out[0][i], b = out[1][i]; if (a && b) rows.push({ desc: list[i][1], a, b, d: diff(a, b) }); }
    return { A: cfgA.label, B: cfgB.label, rows, total: list.length, at: new Date().toLocaleString() };
  }
  const VC = { better: 'ok', worse: 'bad', changed: 'wr', same: '' };
  function render() {
    const c = lastCmp; if (!c) { $('#labHead').innerHTML = ''; $('#labTab').innerHTML = ''; return; }
    const cnt = k => c.rows.filter(r => r.d.verdict === k).length;
    const order = { worse: 0, better: 1, changed: 2, same: 3 }, rows = c.rows.slice().sort((x, y) => order[x.d.verdict] - order[y.d.verdict]);
    $('#labHead').innerHTML = `<div class="row" style="margin-top:10px"><b>A</b> ${esc(c.A)} <span class="mute">→</span> <b>B</b> ${esc(c.B)}</div>
      <div class="row"><span class="chip bad">Worse ${cnt('worse')}</span><span class="chip ok">Better ${cnt('better')}</span><span class="chip wr">Changed ${cnt('changed')}</span><span class="chip">Same ${cnt('same')}</span><span class="mute">${c.rows.length}/${c.total} conditions · same component values for A and B</span></div>`;
    const cell = x => `<div class="mute">Starts ${x.stats.comp_starts} · issue changes ${x.stats.issue_changes ?? '?'} · boots ${x.stats.ctrl_boots} · ${BMC ? 'milk' : 'room'} ${x.stats.T1_end} °C</div>` + (x.faults.filter(f => f.sev !== 'INFO').map(f => `<div><span class="pill ${f.sev}">${f.sev}</span> ${esc(f.title)}</div>`).join('') || '<span class="chip ok">No fault</span>');
    $('#labTab').innerHTML = `<thead><tr><th style="width:22%">Condition</th><th style="width:20%">A</th><th style="width:20%">B</th><th>What changed</th></tr></thead><tbody>` + rows.map(r => `<tr style="vertical-align:top"><td><b>${esc(r.desc)}</b></td><td>${cell(r.a)}</td><td>${cell(r.b)}</td><td><span class="chip ${VC[r.d.verdict]}">${r.d.verdict.toUpperCase()}</span>${r.d.notes.map(([k, t]) => `<div style="color:${k === 'good' ? 'var(--ok)' : k === 'bad' ? 'var(--bad)' : 'inherit'}">${esc(t)}</div>`).join('')}</td></tr>`).join('') + '</tbody>';
  }
  function summaryText() {
    const c = lastCmp; if (!c) return '';
    const g = k => c.rows.filter(r => r.d.verdict === k);
    const sec = (k, h) => g(k).length ? `\n${h}:\n` + g(k).map(r => `- ${r.desc}: ${r.d.notes.map(n => n[1]).join('; ')}`).join('\n') : '';
    return `RC Panel Simulator: comparison report (${c.at})\nPanel: ${A.PANEL.id === 'bmc' ? 'BMC' : 'Refer'}\nA (before): ${c.A}\nB (after):  ${c.B}\nConditions: ${c.rows.length}, same component values for A and B\nWorse ${g('worse').length} · Better ${g('better').length} · Changed ${g('changed').length} · Same ${g('same').length}\n` + sec('worse', 'WORSE') + sec('better', 'BETTER') + sec('changed', 'CHANGED') + (Fix.any(fixCfg) && /fix/i.test(c.B) ? `\n\nFix layer = a simulation of the proposed firmware change (it holds relays / changes the 72 V reading the firmware sees). Confirm by uploading the real new build and running the same comparison.` : '');
  }
  const state = t => { $('#labState').textContent = t; };

  /* ---------- firmware choices for A / B ---------- */
  function firmwares() {
    const f = [{ id: 'def', name: (A.DEFIMG.name || A.PANEL.mainName) + ' (built-in)', img: A.DEFIMG }];
    if (prevImg && prevImg !== A.IMG) f.push({ id: 'prev', name: prevName + ' (previous upload)', img: prevImg });
    if (A.IMG !== A.DEFIMG) f.push({ id: 'cur', name: (A.IMG.name || 'uploaded') + ' (now running)', img: A.IMG });
    return f;
  }
  function cfgOf(v) { const [id, fx] = v.split('|'), fw = firmwares().find(x => x.id === id) || firmwares()[0]; return { img: fw.img, fixes: fx === '1', label: fw.name + (fx === '1' ? ' + what-if fixes: ' + Fix.label(fixCfg) : '') }; }
  function fillSel() {
    const opts = firmwares().flatMap(f => [[f.id + '|0', f.name], [f.id + '|1', f.name + ' + what-if fixes']]);
    for (const id of ['#labA', '#labB']) { const el = $(id), v = el.value; el.innerHTML = opts.map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join(''); if (opts.some(o => o[0] === v)) el.value = v; }
  }
  function preset(kind) {
    fillSel(); const f = firmwares(), cur = A.IMG === A.DEFIMG ? 'def' : 'cur';
    if (kind === 'reg') { $('#labA').value = (f.find(x => x.id === 'prev') ? 'prev' : 'def') + '|0'; $('#labB').value = cur + '|0'; }
    else { $('#labA').value = cur + '|0'; $('#labB').value = cur + '|1'; }
  }
  async function loadPrev() {
    const r = await A.FWDB.get('main_prev'); prevImg = null; prevName = '';
    if (r && r.buf) try { const need = A.PANEL.need || (BMC ? FwEmu.NEEDED.filter(n => n !== 'RemoteCmd_OnMessage') : FwEmu.NEEDED); prevImg = FwEmu.parseElf(r.buf, need); prevImg.name = prevName = r.name.replace(/\.elf$/i, ''); } catch (e) { prevImg = null; }
  }

  /* ---------- what-if fixes card ---------- */
  function renderFixes() {
    const num = (k, u, w) => `<input class="num" style="width:${w || 64}px" data-fxp="${k}" value="${fixCfg[k]}"> ${u}`;
    const par = { minoff: () => `Off-time ${num('minoff_s', 's')}${BMC ? ` · stagger between compressors ${num('stagger_s', 's')}` : ''}`, hyst: () => `Delay ${num('hyst_delay', 's')} · clear above ${num('hyst_reset', 'V')} <span class="mute">(DCVal2 is read from the firmware)</span>`, onecomp: () => '' };
    $('#fxList').innerHTML = FIXES.map(([k, f]) => `<div style="border-top:1px solid var(--line);padding:8px 0"><label class="chk"><input type="checkbox" data-fx="${k}"${fixCfg[k] ? ' checked' : ''}><b>${esc(f.t)}</b></label>
      <div class="mute" style="margin-left:25px">${esc(f.d)}</div><div style="margin-left:25px">${par[k]()}</div><div style="margin-left:25px;font-size:12.5px">Tests: ${esc(f.fixes)}</div></div>`).join('') +
      (P.FIX_PANEL ? '' : `<div class="mute" style="font-size:12.5px;margin-top:4px">${BMC ? 'DCVal2 hysteresis is for the Refer panel (the BMC panel does not measure the 72 V battery).' : 'One-compressor-on-battery is for the BMC panel (the Refer panel has one compressor).'}</div>`);
    document.querySelectorAll('[data-fx]').forEach(x => x.onchange = () => { fixCfg[x.dataset.fx] = x.checked; saveFix(); });
    document.querySelectorAll('[data-fxp]').forEach(x => x.onchange = () => { const v = +x.value; if (isFinite(v) && v >= 0) { fixCfg[x.dataset.fxp] = v; saveFix(); } else x.value = fixCfg[x.dataset.fxp]; });
    $('#fxLive').checked = fixLive;
  }
  function saveFix() { ls.set(KEY + '_fix', fixCfg); attach(A.SIM); badge(); fillSel(); }
  function attach(sim) { if (!sim) return; sim.fx = fixLive && Fix.any(fixCfg) ? Fix.make(fixCfg) : null; }
  function badge() {
    let b = $('#fxBadge'); const on = fixLive && Fix.any(fixCfg);
    if (!b) { b = document.createElement('div'); b.id = 'fxBadge'; b.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:50;cursor:pointer'; b.onclick = () => A.show('lab'); document.body.appendChild(b); }
    b.innerHTML = on ? `<span class="chip wr" title="Open the Test lab">What-if fixes ON in live simulation: ${esc(Fix.label(fixCfg))}</span>` : '';
  }

  /* ---------- my test scenarios card ---------- */
  function renderMine() {
    $('#myList').innerHTML = mine.length ? `<div class="scroll"><table><tr><th>Scenario</th><th>Steps</th><th></th></tr>${mine.map((m, i) => `<tr style="vertical-align:top"><td><b>${esc(m.name)}</b><div class="mute">${Math.round(m.dur / 60 * 10) / 10} min</div></td><td>${m.steps.slice().sort((a, b) => a.t - b.t).map(st => `<div><span class="mono">${hms(st.t)}</span> ${esc(stepLabel(st))}</div>`).join('') || '<span class="mute">no steps (baseline)</span>'}</td>
      <td style="white-space:nowrap"><button class="btn sm" data-my="play" data-i="${i}" title="Reset the live simulation and play this timeline">▶ Watch live</button> <button class="btn sm gh" data-my="edit" data-i="${i}">Edit</button> <button class="btn sm gh" data-my="dup" data-i="${i}">Copy</button> <button class="btn sm gh" data-my="del" data-i="${i}" title="Delete">✕</button></td></tr>`).join('')}</table></div>` : '<p class="mute">No scenarios yet. Press "+ New scenario" or load the example.</p>';
    $('#myEdit').innerHTML = editing ? editor() : ''; if (editing) bindEditor();
  }
  function valCtl(st, i) {
    const c = catOf(st.k) || CAT[0];
    if (c.o) return `<select class="sm" data-sv="${i}">${c.o.map(([v, t]) => `<option value='${JSON.stringify(v)}'${v === st.v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    if (c.tmp) { const m = st.v === null ? 'auto' : st.v <= -900 ? 'fail' : 'val'; return `<select class="sm" data-tm="${i}"><option value="val"${m === 'val' ? ' selected' : ''}>set to</option><option value="fail"${m === 'fail' ? ' selected' : ''}>fails (open)</option><option value="auto"${m === 'auto' ? ' selected' : ''}>back to real value</option></select>${m === 'val' ? ` <input class="num" data-sn="${i}" value="${st.v}"> °C` : ''}`; }
    if (c.n) return `<input class="num" data-sn="${i}" value="${st.v}"> ${c.n}`;
    return `<input class="num" style="width:320px;text-align:left" data-ss="${i}" value="${esc(st.v)}">`;
  }
  const defVal = c => c.o ? c.o[0][0] : c.tmp ? -999 : c.n ? c.def : c.s;
  function editor() {
    const e = editing;
    return `<div class="card" style="border-color:var(--acc);margin-top:10px"><h2>${e.i < 0 ? 'New scenario' : 'Edit scenario'}</h2>
      <div class="row"><span>Name</span><input class="num" style="width:min(420px,90%);text-align:left" id="myName" value="${esc(e.s.name)}" placeholder="e.g. Mains off, fan fail, mains back"><span>Duration</span><input class="num" id="myDur" value="${e.s.dur}"> s <span class="mute">(${hms(e.s.dur)})</span></div>
      <div class="scroll"><table><tr><th>At (s)</th><th>Action</th><th>Value</th><th></th></tr>${e.s.steps.map((st, i) => `<tr><td><input class="num" data-st="${i}" value="${st.t}"> <span class="mute mono">${hms(st.t)}</span></td>
        <td><select class="sm" style="max-width:340px" data-sk="${i}">${CAT.map(c => `<option value="${c.k}"${c.k === st.k ? ' selected' : ''}>${esc(c.t)}</option>`).join('')}</select></td><td>${valCtl(st, i)}</td><td><button class="btn sm gh" data-sdel="${i}" title="Remove step">✕</button></td></tr>`).join('')}</table></div>
      <div class="row"><button class="btn sm gh" id="myAdd">+ Add step</button><span class="mute">Steps run in time order. A step at 0 s sets the starting condition.</span></div>
      <div class="row"><button class="btn" id="mySave">Save</button><button class="btn gh" id="myCancel">Cancel</button><span class="mute" id="myMsg"></span></div></div>`;
  }
  function bindEditor() {
    const e = editing, re = () => { renderMine(); };
    $('#myName').oninput = x => e.s.name = x.target.value;
    $('#myDur').onchange = x => { const v = Math.round(+x.target.value); if (v >= 30 && v <= 86400) e.s.dur = v; re(); };
    document.querySelectorAll('[data-st]').forEach(x => x.onchange = () => { const v = +x.value; if (isFinite(v) && v >= 0) e.s.steps[x.dataset.st].t = Math.round(v); re(); });
    document.querySelectorAll('[data-sk]').forEach(x => x.onchange = () => { const st = e.s.steps[x.dataset.sk]; st.k = x.value; st.v = defVal(catOf(st.k)); re(); });
    document.querySelectorAll('[data-sv]').forEach(x => x.onchange = () => { e.s.steps[x.dataset.sv].v = JSON.parse(x.value); });
    document.querySelectorAll('[data-tm]').forEach(x => x.onchange = () => { const st = e.s.steps[x.dataset.tm]; st.v = x.value === 'auto' ? null : x.value === 'fail' ? -999 : 25; re(); });
    document.querySelectorAll('[data-sn]').forEach(x => x.onchange = () => { const v = +x.value; if (isFinite(v)) e.s.steps[x.dataset.sn].v = v; else x.value = e.s.steps[x.dataset.sn].v; });
    document.querySelectorAll('[data-ss]').forEach(x => x.oninput = () => { e.s.steps[x.dataset.ss].v = x.value; });
    document.querySelectorAll('[data-sdel]').forEach(x => x.onclick = () => { e.s.steps.splice(+x.dataset.sdel, 1); re(); });
    $('#myAdd').onclick = () => { const last = e.s.steps.reduce((m, s) => Math.max(m, s.t), 0); e.s.steps.push({ t: Math.min(e.s.dur, last + 60), k: 'ui.mains_on', v: false }); re(); };
    $('#myCancel').onclick = () => { editing = null; re(); };
    $('#mySave').onclick = () => {
      const s = e.s; if (!s.name.trim()) { $('#myMsg').textContent = 'Give the scenario a name'; return; }
      const late = s.steps.find(st => st.t > s.dur); if (late) { $('#myMsg').textContent = `A step at ${late.t} s is after the end (${s.dur} s): make the duration longer`; return; }
      s.steps.sort((a, b) => a.t - b.t); if (e.i < 0) mine.push(s); else mine[e.i] = s; saveMine(); editing = null; re(); state('Scenario saved. It now runs in the Fault report and in every comparison.');
    };
  }
  const blank = () => ({ id: Date.now().toString(36), name: '', dur: 900, steps: [] });
  function example() {
    const fan = BMC ? 'finj.fan1_fail' : P.FAULT_INJ.cond_fan_fail ? 'finj.cond_fan_fail' : 'finj.' + (Object.keys(P.FAULT_INJ).find(k => /^load/.test(k)) || Object.keys(P.FAULT_INJ)[0]);
    return { id: Date.now().toString(36), name: 'Mains off 60 s, fan fails 300 s, mains back 600 s', dur: 1200, steps: [{ t: 60, k: 'ui.mains_on', v: false }, { t: 300, k: fan, v: true }, { t: 600, k: 'ui.mains_on', v: true }] };
  }

  /* live playback of a scenario in the main simulation */
  let live = null;
  function play(sp) {
    A.newSim(); attach(A.SIM); live = { name: sp.name, dur: sp.dur, acts: sp.steps.slice().sort((a, b) => a.t - b.t), i: 0 };
    A.SIM.ev(`Test scenario started: ${sp.name} (${hms(sp.dur)})`, 'warn'); A.running = true; A.show('wiring');
  }
  function tick(sim) {
    if (!live) return;
    while (live.i < live.acts.length && sim.t >= live.acts[live.i].t) { const st = live.acts[live.i++]; try { apply(sim, st.k, st.v); } catch (e) { } sim.ev('Test step: ' + stepLabel(st), 'warn'); }
    if (sim.t >= live.dur) { sim.ev(`Test scenario finished: ${live.name}`, 'warn'); live = null; A.running = false; }
  }

  /* ---------- build the tab ---------- */
  function build_ui() {
    $('#tab-lab').innerHTML = `
    <div class="card"><h2>Compare runs: regression report and what-if test</h2>
      <p class="mute">Runs every test condition with firmware/setting <b>A</b> and with <b>B</b>, using the same component values, and lists what changed. Use it before each firmware release: upload the new <code>.elf</code> in the Firmware tab and the comparison against the previous firmware starts by itself.</p>
      <div class="row"><button class="btn gh sm" id="labPreReg">Regression: previous firmware → now running</button><button class="btn gh sm" id="labPreFix">What-if: now running, without → with fixes</button></div>
      <div class="row"><b>A</b><select class="sm" id="labA" style="max-width:420px"></select><b>B</b><select class="sm" id="labB" style="max-width:420px"></select></div>
      <div class="row"><span>Conditions</span><select class="sm" id="labSet"><option value="all">All (built-in + mine)</option><option value="builtin">Built-in only</option><option value="mine">My test scenarios only</option></select>
        <label class="chk"><input type="checkbox" id="labAuto"> Run the regression automatically when a new main board .elf is uploaded</label></div>
      <div class="row"><button class="btn" id="labRun">▶ Compare</button><button class="btn gh" id="labStop">Stop</button><button class="btn gh" id="labCopy">Copy summary (for Hazrat)</button><span class="mute" id="labState"></span></div>
      <div class="prog"><div id="labBar"></div></div>
      <div id="labHead"></div><div class="scroll"><table id="labTab" style="min-width:820px;margin-top:8px"></table></div>
    </div>
    <div class="card"><h2>What-if firmware fixes (test a change before Hazrat builds it)</h2>
      <p class="mute">Each fix sits between the real firmware and the panel. The firmware code is not changed: the layer only holds a relay or changes the reading the firmware sees, the way the new code would. So it shows whether the <b>idea</b> of the fix works; confirm later with the real new build (upload it and run the regression).</p>
      <div id="fxList"></div>
      <label class="chk" style="margin-top:8px"><input type="checkbox" id="fxLive"> Also apply the ticked fixes to the live simulation (Wiring view, Panels, Debug)</label>
      <div class="row"><button class="btn" id="fxTest">▶ Test: without vs with these fixes</button></div>
    </div>
    <div class="card"><h2>My test scenarios</h2>
      <p class="mute">Write your own condition as a timeline, for example "60 s mains off, 300 s fan fails, 600 s mains on". Saved scenarios run in the Fault report and in every comparison above. They are kept in this browser; use Export to share them.</p>
      <div id="myList"></div><div id="myEdit"></div>
      <div class="row"><button class="btn sm" id="myNew">+ New scenario</button><button class="btn sm gh" id="myEx">+ Load example</button><button class="btn sm gh" id="myExp">Export (copy JSON)</button><button class="btn sm gh" id="myImpBtn">Import JSON</button></div>
      <div id="myImpBox" class="hidden"><textarea id="myImpTxt" class="num" style="width:100%;min-height:90px;text-align:left;font:12px monospace" placeholder="Paste exported scenarios here"></textarea><div class="row"><button class="btn sm" id="myImpGo">Import</button></div></div>
    </div>`;
    fillSel(); preset('reg'); renderFixes(); renderMine(); render();
    $('#labAuto').checked = auto; $('#labAuto').onchange = e => { auto = e.target.checked; ls.set(KEY + '_auto', auto); };
    $('#labPreReg').onclick = () => preset('reg'); $('#labPreFix').onclick = () => preset('fix');
    $('#labRun').onclick = () => compare(cfgOf($('#labA').value), cfgOf($('#labB').value), $('#labSet').value);
    $('#labStop').onclick = () => { cancel = true; };
    $('#labCopy').onclick = async () => { const t = summaryText(); if (!t) { state('Run a comparison first'); return; } try { await navigator.clipboard.writeText(t); state('Summary copied'); } catch (e) { state('Copy blocked by the browser'); } };
    $('#fxLive').onchange = e => { fixLive = e.target.checked; ls.set(KEY + '_fixlive', fixLive); attach(A.SIM); badge(); };
    $('#fxTest').onclick = () => { if (!Fix.any(fixCfg)) { state('Tick at least one fix first'); return; } preset('fix'); compare(cfgOf($('#labA').value), cfgOf($('#labB').value), $('#labSet').value); $('#labHead').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    $('#myNew').onclick = () => { editing = { i: -1, s: blank() }; renderMine(); };
    $('#myEx').onclick = () => { editing = { i: -1, s: example() }; renderMine(); };
    $('#myList').onclick = e => {
      const b = e.target.closest('[data-my]'); if (!b) return; const i = +b.dataset.i, m = mine[i];
      if (b.dataset.my === 'play') play(m);
      else if (b.dataset.my === 'edit') { editing = { i, s: JSON.parse(JSON.stringify(m)) }; renderMine(); }
      else if (b.dataset.my === 'dup') { const c = JSON.parse(JSON.stringify(m)); c.id = Date.now().toString(36); c.name += ' (copy)'; mine.push(c); saveMine(); renderMine(); }
      else if (b.dataset.my === 'del') { if (b.dataset.sure) { mine.splice(i, 1); saveMine(); renderMine(); } else { b.dataset.sure = 1; b.textContent = 'Delete?'; } }
    };
    $('#myExp').onclick = async () => { try { await navigator.clipboard.writeText(JSON.stringify({ panel: A.PANEL.id, scenarios: mine }, null, 1)); state(`${mine.length} scenarios copied as JSON`); } catch (e) { state('Copy blocked by the browser'); } };
    $('#myImpBtn').onclick = () => $('#myImpBox').classList.toggle('hidden');
    $('#myImpGo').onclick = () => {
      try { const j = JSON.parse($('#myImpTxt').value), list = Array.isArray(j) ? j : j.scenarios; let n = 0;
        for (const s of list || []) { if (!s.name || !Array.isArray(s.steps)) continue; s.id = (s.id || '') + Date.now().toString(36) + n; s.dur = +s.dur || 900; s.steps = s.steps.filter(st => catOf(st.k)); mine.push(s); n++; }
        saveMine(); renderMine(); $('#myImpBox').classList.add('hidden'); state(`Imported ${n} scenarios`); } catch (e) { state('Not valid JSON: ' + e.message); }
    };
    badge();
  }

  /* called by app.js */
  globalThis.Lab = {
    myScenarios, attach, tick,
    onShow() { fillSel(); renderFixes(); },
    async onNewFirmware() { await loadPrev(); fillSel(); if (!auto) return; A.show('lab'); preset('reg'); compare(cfgOf($('#labA').value), cfgOf($('#labB').value), 'all'); },
    async init() { await loadPrev(); build_ui(); attach(A.SIM); },
  };
})();
