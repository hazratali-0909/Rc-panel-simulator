/* newpanel.js - Panel builder: describe a panel (same RC main + UI board), upload its firmware, open it in custom.html. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s), esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const G = PlantGen, S = PanelStore;
  const MAIN_NEED = ['StartMainTask', 'StartTaskSlave', 'SetOutput', 'GetDigInp', 'GetTemp', 'osDelay', 'sys', 'ModbusDATA'];
  const MAIN_OPT = ['GetPressureBar', 'GetDCVoltage', 'current_power_state'];
  const TPL = {
    empty: { names: 'refer', supply: { phases: 1 }, relays: {}, di: {}, temps: {}, press: {} },
    refer: { names: 'refer', supply: { phases: 1, inverter: true, inv_kVA: 7, inv_surge: 2, battery: true, battery_V: 72, battery_sense: true, space: 'medium' },
      relays: { 1: { type: 'compressor', name: 'Compressor 1 (K1)', comp: 1, kw: 1.65, ph: 1 }, 2: { type: 'fan_cond', name: 'Condenser fan' }, 3: { type: 'fan_evap', name: 'Evaporator fan' }, 4: { type: 'heater', name: 'Defrost heater', kw: 1 }, 5: { type: 'sv', name: 'SV5' }, 6: { type: 'sv', name: 'SV6' }, 7: { type: 'sv', name: 'SV7' }, 8: { type: 'sv', name: 'SV8' }, 9: { type: 'charger', name: 'Charger relay' } },
      di: { 1: { type: 'mains', name: 'K0 mains present' }, 3: { type: 'vprd', name: 'VPRD2M voltage OK' }, 4: { type: 'hp', name: 'PS1 pressure switch', comp: 1 }, 5: { type: 'door', name: 'Door switch' } },
      temps: { 1: { loc: 'space', name: 'Room' }, 2: { loc: 'evap', name: 'Evaporator' }, 3: { loc: 'product', name: 'Product' }, 4: { loc: 'cond', name: 'Condenser' }, 5: { loc: 'discharge', name: 'Discharge', comp: 1 } },
      press: { 1: { loc: 'high', comp: 1 }, 2: { loc: 'low', comp: 1 } } },
    bmc: { names: 'bmc', supply: { phases: 3, inverter: true, inv_kVA: 15, inv_surge: 2.3, battery: false, space: 'medium' },
      relays: { 1: { type: 'compressor', name: 'Compressor 1 (K1)', comp: 1, kw: 2.74, ph: 3 }, 2: { type: 'fan_cond', name: 'Condenser fan 1' }, 3: { type: 'compressor', name: 'Compressor 2 (K2)', comp: 2, kw: 2.74, ph: 3 }, 4: { type: 'fan_cond', name: 'Condenser fan 2' }, 5: { type: 'sv', name: 'SV5' }, 6: { type: 'sv', name: 'SV6' }, 7: { type: 'sv', name: 'SV7' }, 8: { type: 'sv', name: 'SV8' }, 9: { type: 'agitator', name: 'Agitator' } },
      di: { 1: { type: 'vprd', name: 'VPRD2M phase OK' }, 2: { type: 'mcb', name: 'MCB 5A aux' }, 3: { type: 'vprd', name: 'VPRD2M phase OK' }, 4: { type: 'hp', name: 'PS1', comp: 1 }, 5: { type: 'hp', name: 'PS2', comp: 2 } },
      temps: { 1: { loc: 'product', name: 'Milk' }, 2: { loc: 'evap', name: 'Storage coil' }, 3: { loc: 'space', name: 'Storage' }, 4: { loc: 'discharge', name: 'Comp 1 discharge', comp: 1 }, 5: { loc: 'discharge', name: 'Comp 2 discharge', comp: 2 } },
      press: { 1: { loc: 'high', comp: 1 } } },
  };
  let cur = null, curId = null, pending = { main: null, ui: null }, list = [];
  const msg = (t, k) => { const m = $('#msg'); m.textContent = t; m.className = k === 'bad' ? 'err' : 'mute'; };
  const opts = (o, v) => Object.entries(o).map(([k, x]) => `<option value="${k}"${k === v ? ' selected' : ''}>${esc(x.t)}</option>`).join('');
  const num = (v, d) => { const x = parseFloat(String(v).replace(',', '.')); return isFinite(x) ? x : d; };

  /* ---------- list ---------- */
  async function refresh() {
    $('#where').textContent = 'Saved in: ' + S.where();
    try { list = await S.list(); } catch (e) { $('#list').innerHTML = `<span class="err">Could not read panels: ${esc(e.message || e)}</span>`; return; }
    $('#list').innerHTML = list.length ? `<table><tr><th>Panel</th><th>Supply</th><th>Firmware</th><th>Saved</th><th></th></tr>${list.map(r => { const c = G.norm(r.d.cfg); const comps = Object.values(c.relays).filter(x => x.type === 'compressor').length;
      return `<tr><td><b>${esc(c.name || r.d.name || '(no name)')}</b><div class="mute">${esc(r.d.by || '')}</div></td><td class="mute">${c.supply.phases}-phase · ${comps} compressor${comps === 1 ? '' : 's'}${c.supply.inverter ? ' · inverter' : ''}</td>
      <td class="mute">${r.d.fw && r.d.fw.main ? esc(r.d.fw.main.name) : '<span class="chip wr">no firmware</span>'}${r.d.fw && r.d.fw.ui ? '<br>UI: ' + esc(r.d.fw.ui.name) : ''}</td><td class="mute">${r.d.updated ? esc(new Date(r.d.updated).toLocaleString()) : ''}${r.d.updated_by ? '<br>' + esc(r.d.updated_by) : ''}</td>
      <td style="white-space:nowrap"><a class="btn sm" href="custom.html?id=${encodeURIComponent(r.id)}"${r.d.fw && r.d.fw.main ? '' : ' style="opacity:.5;pointer-events:none"'}>▶ Open simulator</a> <button class="btn gh sm" data-edit="${esc(r.id)}">Edit</button> <button class="btn gh sm" data-copy="${esc(r.id)}">Copy</button></td></tr>`; }).join('')}</table>` : '<span class="mute">No panels yet. Press "+ Build a new panel".</span>';
  }
  $('#list').addEventListener('click', e => {
    const ed = e.target.closest('[data-edit]'), cp = e.target.closest('[data-copy]');
    if (ed) { const r = list.find(x => x.id === ed.dataset.edit); if (r) open(r.d, r.id); }
    if (cp) { const r = list.find(x => x.id === cp.dataset.copy); if (r) { const d = JSON.parse(JSON.stringify(r.d)); d.cfg.name = (d.cfg.name || '') + ' (copy)'; open(d, null); msg('Copy: the firmware is kept. Press Save to store it as a new panel.'); } }
  });

  /* ---------- form ---------- */
  function open(d, id) {
    cur = JSON.parse(JSON.stringify(d)); curId = id; pending = { main: null, ui: null };
    cur.cfg = G.norm(cur.cfg); cur.fw = cur.fw || {};
    $('#form').classList.remove('hidden'); $('#formTitle').textContent = id ? 'Edit panel' : 'New panel'; fill(); msg('');
    $('#form').scrollIntoView({ behavior: 'smooth' });
  }
  function fill() {
    const c = cur.cfg, s = c.supply;
    $('#p_name').value = c.name || ''; $('#p_by').value = cur.by || ''; $('#p_desc').value = c.desc || ''; $('#p_names').value = c.names;
    $('#s_phases').value = s.phases; $('#s_inv').value = s.inverter ? 1 : 0; $('#s_kva').value = s.inv_kVA; $('#s_surge').value = s.inv_surge; $('#s_batt').value = s.battery ? 1 : 0;
    $('#s_bv').value = s.battery_V; $('#s_bsense').value = s.battery_sense ? 1 : 0; $('#s_car').value = s.car12; $('#s_space').value = s.space; $('#s_ta').value = s.Ta; $('#s_hp').value = s.hp_cut;
    showSupply(); drawTables(); drawFw();
  }
  function showSupply() { document.querySelectorAll('[data-show="inv"]').forEach(x => x.classList.toggle('hidden', $('#s_inv').value !== '1')); document.querySelectorAll('[data-show="batt"]').forEach(x => x.classList.toggle('hidden', $('#s_batt').value !== '1')); }
  $('#s_inv').onchange = showSupply; $('#s_batt').onchange = showSupply;
  const compSel = (v, attr) => `<select class="tiny" ${attr}>${[1, 2, 3, 4].map(n => `<option${n === +v ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  function drawTables() {
    const c = cur.cfg;
    $('#relays').innerHTML = '<tr><th>Relay</th><th>Load</th><th>Name</th><th>Details</th></tr>' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => { const r = c.relays[i];
      const det = r.type === 'compressor' ? `No. ${compSel(r.comp, `data-r="${i}" data-f="comp"`)} kW <input type="text" class="tiny" data-r="${i}" data-f="kw" value="${r.kw}"> <select class="small" data-r="${i}" data-f="ph"><option value="1"${r.ph == 1 ? ' selected' : ''}>1-phase</option><option value="3"${r.ph == 3 ? ' selected' : ''}>3-phase</option></select>`
        : r.type === 'heater' ? `kW <input type="text" class="tiny" data-r="${i}" data-f="kw" value="${r.kw}">` : r.type === 'none' ? '' : `A <input type="text" class="tiny" data-r="${i}" data-f="A" value="${r.A}">`;
      return `<tr><td class="k">R${i}${i === 9 ? ' (CO)' : ''}</td><td><select data-r="${i}" data-f="type">${opts(G.LOADS, r.type)}</select></td><td><input type="text" data-r="${i}" data-f="name" value="${esc(r.type === 'none' ? '' : r.name)}"${r.type === 'none' ? ' disabled' : ''}></td><td style="white-space:nowrap">${det}</td></tr>`; }).join('');
    $('#dis').innerHTML = '<tr><th>Input</th><th>Switch</th><th>Name</th><th>Compressor</th><th>Reverse</th></tr>' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => { const d = c.di[i], needC = ['hp', 'lp', 'oload'].includes(d.type);
      return `<tr><td class="k">DI${i}</td><td><select data-d="${i}" data-f="type">${opts(G.DIS, d.type)}</select></td><td><input type="text" data-d="${i}" data-f="name" value="${esc(d.type === 'none' ? '' : d.name)}"${d.type === 'none' ? ' disabled' : ''}></td><td>${needC ? compSel(d.comp, `data-d="${i}" data-f="comp"`) : ''}</td><td>${d.type === 'none' ? '' : `<input type="checkbox" data-d="${i}" data-f="invert"${d.invert ? ' checked' : ''}>`}</td></tr>`; }).join('');
    $('#temps').innerHTML = '<tr><th>Sensor</th><th>Fitted at</th><th>Name</th><th>Compressor</th></tr>' + [1, 2, 3, 4, 5].map(i => { const t = c.temps[i];
      return `<tr><td class="k">T${i}</td><td><select data-t="${i}" data-f="loc">${opts(G.TEMPS, t.loc)}</select></td><td><input type="text" data-t="${i}" data-f="name" value="${esc(t.loc === 'none' ? '' : t.name)}"${t.loc === 'none' ? ' disabled' : ''}></td><td>${['discharge', 'suction'].includes(t.loc) ? compSel(t.comp, `data-t="${i}" data-f="comp"`) : ''}</td></tr>`; }).join('');
    $('#press').innerHTML = '<tr><th>Input</th><th>4-20 mA pressure sensor</th><th>Name</th><th>Compressor</th></tr>' + [1, 2, 3].map(i => { const p = c.press[i];
      return `<tr><td class="k">A/${i - 1}</td><td><select data-p="${i}" data-f="loc">${opts(G.PRESS, p.loc)}</select></td><td><input type="text" data-p="${i}" data-f="name" value="${esc(p.loc === 'none' ? '' : p.name)}"${p.loc === 'none' ? ' disabled' : ''}></td><td>${p.loc !== 'none' ? compSel(p.comp, `data-p="${i}" data-f="comp"`) : ''}</td></tr>`; }).join('');
  }
  /* table edits */
  document.addEventListener('change', e => {
    const x = e.target; if (!cur) return;
    const grp = x.dataset.r ? ['relays', x.dataset.r] : x.dataset.d ? ['di', x.dataset.d] : x.dataset.t ? ['temps', x.dataset.t] : x.dataset.p ? ['press', x.dataset.p] : null; if (!grp) return;
    const o = cur.cfg[grp[0]][grp[1]], f = x.dataset.f;
    if (f === 'invert') o.invert = x.checked;
    else if (f === 'type' || f === 'loc') { o[f] = x.value; o.name = ''; if (x.value === 'compressor') { o.kw = ''; o.ph = $('#s_phases').value; } delete o.A; cur.cfg = G.norm(cur.cfg); drawTables(); }
    else if (f === 'name') o.name = x.value.trim();
    else o[f] = f === 'comp' || f === 'ph' ? +x.value : num(x.value, o[f]);
  });
  document.addEventListener('input', e => { const x = e.target; if (cur && x.dataset.f === 'name') { const g = x.dataset.r ? 'relays' : x.dataset.d ? 'di' : x.dataset.t ? 'temps' : x.dataset.p ? 'press' : null; if (g) cur.cfg[g][x.dataset.r || x.dataset.d || x.dataset.t || x.dataset.p].name = x.value.trim(); } });

  /* ---------- firmware ---------- */
  function drawFw() {
    for (const w of ['main', 'ui']) {
      const p = pending[w], m = cur.fw[w];
      $('#fw_' + w).innerHTML = p ? `${esc(p.file.name)} · ${(p.file.size / 1024).toFixed(0)} KB · ${p.ok ? '<span class="chip ok">checked</span>' : '<span class="chip bad">not usable</span>'} ${esc(p.note)} <span class="mute">(stored when you press Save)</span>`
        : m ? `${esc(m.name)} · ${(m.size / 1024).toFixed(0)} KB <span class="chip ac">stored</span>` : 'none';
    }
  }
  document.querySelectorAll('[data-elf]').forEach(inp => inp.onchange = async () => {
    const f = inp.files[0], w = inp.dataset.elf; inp.value = ''; if (!f || !cur) return;
    try {
      const buf = await f.arrayBuffer();
      const img = FwEmu.parseElf(buf, w === 'main' ? MAIN_NEED : UiEmuMod.UI_NEEDED);
      const miss = w === 'main' ? MAIN_OPT.filter(n => !(n in img.syms)) : [];
      const dbg = img.vars && img.vars.sys;
      pending[w] = { file: f, ok: true, note: (dbg ? 'debug info found (Debug tab works)' : 'no debug info: issue/scenario names and the Debug tab need a Debug build') + (miss.length ? ` · not found: ${miss.join(', ')} (those readings are not used)` : '') };
    } catch (e) { pending[w] = { file: f, ok: false, note: e.message }; }
    drawFw();
  });

  /* ---------- save ---------- */
  function collect() {
    const c = cur.cfg, s = c.supply;
    c.name = $('#p_name').value.trim(); c.desc = $('#p_desc').value.trim(); c.names = $('#p_names').value; cur.by = $('#p_by').value.trim();
    s.phases = +$('#s_phases').value; s.inverter = $('#s_inv').value === '1'; s.inv_kVA = num($('#s_kva').value, 7); s.inv_surge = num($('#s_surge').value, 2);
    s.battery = $('#s_batt').value === '1'; s.battery_V = num($('#s_bv').value, 72); s.battery_sense = s.battery && $('#s_bsense').value === '1';
    s.car12 = num($('#s_car').value, 12.6); s.space = $('#s_space').value; s.Ta = num($('#s_ta').value, 32); s.hp_cut = num($('#s_hp').value, 26);
    cur.cfg = G.norm(c);
  }
  function check() {
    const c = cur.cfg, errs = [];
    if (!c.name) errs.push('Give the panel a name');
    if (!(pending.main && pending.main.ok) && !cur.fw.main) errs.push('Choose the main board .elf');
    if (pending.main && !pending.main.ok) errs.push('Main .elf is not usable: ' + pending.main.note);
    if (pending.ui && !pending.ui.ok) errs.push('UI .elf is not usable: ' + pending.ui.note);
    const nums = Object.values(c.relays).filter(r => r.type === 'compressor').map(r => r.comp);
    if (new Set(nums).size !== nums.length) errs.push('Two relays have the same compressor number');
    return errs;
  }
  async function save(andOpen) {
    if (!cur) return; collect(); const errs = check();
    if (errs.length) { msg(errs.join(' · '), 'bad'); return; }
    const id = curId || S.newId();
    try {
      msg('Saving…');
      for (const w of ['main', 'ui']) if (pending[w] && pending[w].ok) { msg(`Uploading ${pending[w].file.name}…`); cur.fw[w] = await S.putElf(id, w, pending[w].file); }
      cur.name = cur.cfg.name; await S.save(id, cur); curId = id; pending = { main: null, ui: null }; drawFw();
      msg('Saved ✓'); await refresh();
      if (andOpen) location.href = 'custom.html?id=' + encodeURIComponent(id);
    } catch (e) { msg('Could not save: ' + (e && e.message ? e.message : e) + (/row-level|policy|403/i.test(String(e && e.message)) ? ' (saving needs role admin or editor in the team table)' : ''), 'bad'); }
  }
  $('#save').onclick = () => save(false); $('#saveOpen').onclick = () => save(true);
  $('#cancel').onclick = () => { $('#form').classList.add('hidden'); cur = null; };
  $('#newBtn').onclick = () => open({ cfg: JSON.parse(JSON.stringify(TPL.empty)) }, null);
  document.querySelectorAll('[data-tpl]').forEach(b => b.onclick = () => { const t = JSON.parse(JSON.stringify(TPL[b.dataset.tpl])); t.name = ''; open({ cfg: t }, null); });

  (async () => { if (globalThis.SB && SB.client) await SB.ready; refresh(); })();
})();
