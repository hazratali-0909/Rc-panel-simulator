/* newpanel.js - "Request a new panel" page. Stores each request in the artifact db (panel_requests/<id>),
   drawings/datasheets as artifact assets. Claude reads them later to build the panel. Firmware .elf is only checked here. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const msg = (t, cls) => { const m = $('#msg'); m.textContent = t; m.className = cls ? 'chip ' + cls : 'mute'; };

  const RELAYS = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9 (CO IN / CO Out)'];
  const DIS = Array.from({ length: 10 }, (_, i) => 'DI' + (i + 1));
  const ANS = ['S1 (A10)', 'S2 (A11)', 'S3 (A12)', 'S4 (A13)', 'S5 (A3)', 'A/0 (4-20 mA)', 'A/1 (4-20 mA)', 'A/2 (4-20 mA)', '12V terminal', '72V terminal'];
  const MAIN_NEED = ['StartMainTask', 'StartTaskSlave', 'SetOutput', 'GetDigInp', 'GetTemp', 'GetPressureBar', 'GetDCVoltage', 'osDelay', 'sys', 'ModbusDATA', 'current_power_state'];
  const UI_NEED = (globalThis.UiEmuMod && globalThis.UiEmuMod.UI_NEEDED) || ['StartDefaultTask', 'StartTaskMaster', 'ModbusQuery', 'Button_Read', 'lcd_write_command', 'lcd_write_data', 'osDelay', 'ulTaskGenericNotifyTake', 'ModbusDATA'];

  // ---------- tables
  $('#t_relay').innerHTML = RELAYS.map((r, i) => `<tr><td class="k">${r}</td><td><input type="text" data-r="${i}.load" maxlength="120" placeholder="e.g. K1 coil → compressor 1"></td><td><input type="text" data-r="${i}.rating" maxlength="80" placeholder="e.g. 0.82 A fan"></td><td><input type="text" data-r="${i}.note" maxlength="200"></td></tr>`).join('');
  $('#t_di').innerHTML = DIS.map((d, i) => `<tr><td class="k">${d}</td><td><input type="text" data-d="${i}.src" maxlength="120" placeholder="e.g. PS1 pressure switch"></td>
    <td><select data-d="${i}.normal"><option value="">–</option><option>closed</option><option>open</option></select></td>
    <td><select data-d="${i}.fault"><option value="">–</option><option>open</option><option>closed</option><option>no fault (signal only)</option></select></td>
    <td><input type="text" data-d="${i}.note" maxlength="200"></td></tr>`).join('');
  $('#t_an').innerHTML = ANS.map((a, i) => `<tr><td class="k">${a}</td><td><input type="text" data-a="${i}.what" maxlength="120" placeholder="${i < 5 ? 'e.g. NTC 10k milk probe' : i < 8 ? 'e.g. 0-30 bar transmitter' : 'e.g. not used'}"></td><td><input type="text" data-a="${i}.where" maxlength="120"></td><td><input type="text" data-a="${i}.range" maxlength="80"></td></tr>`).join('');

  // ---------- state
  let db = null, assets = null, cur = blank(), curId = null, reqs = [];
  function blank() { return { name: '', by: '', phase: '', batt: '', desc: '', files: { wiring: [], piping: [], datasheets: [] }, fw: {}, relays: RELAYS.map(() => ({})), di: DIS.map(() => ({})), analog: ANS.map(() => ({})), logic: {}, status: 'draft' }; }
  const fields = { p_name: 'name', p_by: 'by', p_phase: 'phase', p_batt: 'batt', p_desc: 'desc' };
  const lfields = { l_modes: 'modes', l_sp: 'setpoints', l_iss: 'issues', l_note: 'notes' };
  function collect() {
    for (const [id, k] of Object.entries(fields)) cur[k] = $('#' + id).value.trim();
    for (const [id, k] of Object.entries(lfields)) cur.logic[k] = $('#' + id).value.trim();
    document.querySelectorAll('[data-r]').forEach(x => { const [i, k] = x.dataset.r.split('.'); cur.relays[i][k] = x.value.trim(); });
    document.querySelectorAll('[data-d]').forEach(x => { const [i, k] = x.dataset.d.split('.'); cur.di[i][k] = x.value.trim(); });
    document.querySelectorAll('[data-a]').forEach(x => { const [i, k] = x.dataset.a.split('.'); cur.analog[i][k] = x.value.trim(); });
    return cur;
  }
  function fill() {
    for (const [id, k] of Object.entries(fields)) $('#' + id).value = cur[k] || '';
    for (const [id, k] of Object.entries(lfields)) $('#' + id).value = (cur.logic || {})[k] || '';
    document.querySelectorAll('[data-r]').forEach(x => { const [i, k] = x.dataset.r.split('.'); x.value = ((cur.relays || [])[i] || {})[k] || ''; });
    document.querySelectorAll('[data-d]').forEach(x => { const [i, k] = x.dataset.d.split('.'); x.value = ((cur.di || [])[i] || {})[k] || ''; });
    document.querySelectorAll('[data-a]').forEach(x => { const [i, k] = x.dataset.a.split('.'); x.value = ((cur.analog || [])[i] || {})[k] || ''; });
    drawFiles(); drawFw();
  }
  function drawFiles() {
    for (const g of ['wiring', 'piping', 'datasheets']) {
      const list = (cur.files || {})[g] || [];
      $('#f_' + g).innerHTML = list.length ? list.map((f, i) => `<li>📎 <a href="/_blob/${encodeURIComponent(f.id)}" target="_blank" rel="noopener">${esc(f.name)}</a> <span class="mute">${(f.size / 1024 / 1024).toFixed(1)} MB</span> <span class="sp"></span><button class="btn gh sm" type="button" data-rm="${g}.${i}" title="Remove from this request">✕</button></li>`).join('') : '<li class="mute">none yet</li>';
    }
  }
  function drawFw() {
    for (const w of ['main', 'ui']) {
      const r = (cur.fw || {})[w], el = $('#e_' + w);
      if (!r) { el.innerHTML = 'not checked'; continue; }
      el.innerHTML = `<b>${esc(r.name)}</b> · ${(r.size / 1024).toFixed(0)} KB · ` + (r.err ? `<span class="chip bad">${esc(r.err)}</span>` :
        (r.missing.length ? `<span class="chip wr">missing: ${esc(r.missing.join(', '))}</span><div class="mute">Claude can still add it, but needs these functions mapped by hand.</div>` : '<span class="chip ok">all simulator hooks found</span>') +
        ` <span class="chip ${r.debug ? 'ok' : 'wr'}">${r.debug ? 'debug info present' : 'no debug info: build with -g'}</span>`);
    }
  }

  // ---------- firmware check (local only)
  document.querySelectorAll('[data-elf]').forEach(inp => inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return; const w = inp.dataset.elf;
    try {
      const buf = await f.arrayBuffer(), img = FwEmu.parseElf(buf, []), need = w === 'main' ? MAIN_NEED : UI_NEED;
      const u8 = new Uint8Array(buf), pat = [...'.debug_info'].map(c => c.charCodeAt(0));
      let debug = false; for (let i = 0; i < u8.length - pat.length && !debug; i++) { if (u8[i] === 46 && pat.every((c, j) => u8[i + j] === c)) debug = true; }
      cur.fw[w] = { name: f.name, size: f.size, missing: need.filter(n => !(n in img.syms)), syms: Object.keys(img.syms).length, debug, checked: new Date().toISOString() };
    } catch (e) { cur.fw[w] = { name: f.name, size: f.size, err: e.message, missing: [] }; }
    inp.value = ''; drawFw(); msg('Firmware checked. Remember to attach this .elf in the Claude chat.');
  });

  // ---------- uploads
  document.querySelectorAll('[data-up]').forEach(inp => inp.onchange = async () => {
    const g = inp.dataset.up, files = [...inp.files]; inp.value = '';
    if (!assets) { msg('Uploads need the shared store (open the simulator on claude.ai).', 'wr'); return; }
    for (const f of files) {
      if (f.size > 32 * 1024 * 1024) { msg(f.name + ': larger than 32 MB', 'bad'); continue; }
      msg('Uploading ' + f.name + ' …');
      try { const a = await assets.upload(f); cur.files[g].push({ id: a.id, name: f.name.slice(0, 120), size: a.sizeBytes || f.size, type: a.contentType || f.type }); drawFiles(); msg('Uploaded ' + f.name + ' (press Save draft or Submit)', 'ok'); }
      catch (e) { msg(f.name + ': ' + (e && e.message ? e.message : 'upload failed'), 'bad'); }
    }
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-rm]'); if (!b) return; const [g, i] = b.dataset.rm.split('.');
    cur.files[g].splice(+i, 1); drawFiles(); msg('Removed from this request (press Save draft)');
  });

  // ---------- save / submit
  async function save(status) {
    collect();
    if (!cur.name) { msg('Please give the panel a name first', 'bad'); $('#p_name').focus(); return; }
    if (status === 'submitted' && !cur.files.wiring.length) { if (!confirm('No wiring diagram uploaded. Submit anyway?')) return; }
    cur.status = status; cur.updated = new Date().toISOString();
    if (!db) { msg('Not connected to the shared store: use "Copy as text" and paste it in the Claude chat.', 'wr'); return; }
    try {
      if (!curId) curId = 'p' + Date.now().toString(36);
      await db.doc('panel_requests/' + curId).set(JSON.parse(JSON.stringify(cur)));
      msg(status === 'submitted' ? 'Submitted ✓ Now tell Claude in chat: "New panel request ' + cur.name + ' is ready" and attach the .elf files.' : 'Draft saved ✓', 'ok');
    } catch (e) { msg('Could not save: ' + (e && e.message ? e.message : e), 'bad'); }
  }
  $('#saveDraft').onclick = () => save(cur.status && cur.status !== 'draft' ? cur.status : 'draft');
  $('#submit').onclick = () => save('submitted');
  $('#copyJson').onclick = async () => {
    collect(); const t = 'RC Panel Simulator - new panel request\n' + JSON.stringify(cur, null, 1);
    try { await navigator.clipboard.writeText(t); msg('Copied ✓ Paste it in the Claude chat.', 'ok'); }
    catch (e) { const w = document.createElement('textarea'); w.value = t; document.body.appendChild(w); w.select(); try { document.execCommand('copy'); msg('Copied ✓', 'ok'); } catch (_) { msg('Copy failed', 'bad'); } w.remove(); }
  };
  $('#newReq').onclick = () => { cur = blank(); curId = null; fill(); msg('New empty request'); $('#p_name').focus(); };

  // ---------- request list
  const STAT = { draft: 'wr', submitted: 'ac', 'in progress': 'ac', done: 'ok', 'needs info': 'bad' };
  function drawList() {
    if (!db) return;
    $('#reqList').innerHTML = reqs.length ? reqs.map(r => `<div class="req"><b>${esc(r.d.name || '(no name)')}</b><span class="chip ${STAT[r.d.status] || 'ac'}">${esc(r.d.status || 'draft')}</span>
      <span class="mute">${esc(r.d.by || '')} · ${r.d.updated ? esc(new Date(r.d.updated).toLocaleString()) : ''}</span>${r.d.claude_note ? `<span class="mute">Claude: ${esc(r.d.claude_note)}</span>` : ''}
      <span class="sp"></span><button class="btn gh sm" data-open="${esc(r.id)}">${r.id === curId ? 'Open (editing)' : 'Open'}</button></div>`).join('') : '<span class="mute">No requests yet.</span>';
  }
  $('#reqList').addEventListener('click', e => {
    const b = e.target.closest('[data-open]'); if (!b) return; const r = reqs.find(x => x.id === b.dataset.open); if (!r) return;
    cur = Object.assign(blank(), JSON.parse(JSON.stringify(r.d))); cur.files = Object.assign({ wiring: [], piping: [], datasheets: [] }, cur.files || {}); cur.fw = cur.fw || {}; curId = r.id; fill(); drawList(); msg('Opened ' + (cur.name || ''));
    window.scrollTo({ top: $('#form').offsetTop - 10, behavior: 'smooth' });
  });

  fill();
  // ---------- connect (db + assets); the page works without them (copy as text)
  const tm = setTimeout(() => { if (!db) { $('#dbNote').textContent = 'Shared store not available here (offline copy or not signed in). You can still fill the form and use "Copy as text" to send it to Claude in chat.'; $('#reqList').textContent = '–'; } }, 10000);
  (async () => {
    if (globalThis.SB && SB.client) {
      try {
        db = { doc: p => ({ set: o => SB.db.save(p.split('/')[1], o) }),
               collection: () => ({ onSnapshot(cb, err) { const pull = () => SB.db.list().then(l => cb({ docs: l.map(r => ({ id: r.id, data: () => r.d })) })).catch(err); pull(); SB.db.subscribe(pull); } }) };
        assets = { upload: f => SB.assets.upload(f, curId || ('p' + Date.now().toString(36))) };
        clearTimeout(tm);
        $('#dbNote').textContent = 'Connected to the team Supabase: requests and files are shared with every signed-in team member.';
        db.collection('panel_requests').onSnapshot(snap => { reqs = snap.docs.map(d => ({ id: d.id, d: d.data() })).sort((a, b) => String(b.d.updated || '').localeCompare(String(a.d.updated || ''))); drawList(); },
          err => { $('#reqList').textContent = 'Could not read requests: ' + (err && err.message ? err.message : err); });
        return;
      } catch (e) { }
    }
    try {
      let c = globalThis.claude; for (let i = 0; i < 40 && !(c && c.use); i++) { await new Promise(r => setTimeout(r, 250)); c = globalThis.claude; }
      if (!c || !c.use) throw new Error('no runtime');
      db = await c.use('db');
      if (!db) throw new Error('no db');
      assets = await c.use('assets');
      clearTimeout(tm);
      $('#dbNote').textContent = 'Connected: requests and files are shared with everyone who can open this simulator, and Claude can read them.' + (assets ? '' : ' (You can fill and submit; file uploads need edit access to the simulator.)');
      if (!assets) $('#upNote').textContent = 'Uploads are not available for your access level: ask the simulator owner, or attach the files in the Claude chat.';
      db.collection('panel_requests').onSnapshot(snap => { reqs = snap.docs.map(d => ({ id: d.id || (d.ref && d.ref.id), d: d.data() })).sort((a, b) => String(b.d.updated || '').localeCompare(String(a.d.updated || ''))); drawList(); },
        err => { $('#reqList').textContent = 'Could not read requests: ' + (err && err.message ? err.message : err); });
    } catch (e) { clearTimeout(tm); $('#dbNote').textContent = 'Shared store not available here (offline copy or not signed in). Fill the form and use "Copy as text" to send it to Claude in chat.'; $('#reqList').textContent = '–'; }
  })();
})();
