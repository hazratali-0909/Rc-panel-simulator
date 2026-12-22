/* wiring.js - live wiring diagram (layout and order as "Refer System 2.0 wiring diagram Rev C").
   build(svgEl, onPick) draws it once; update(sim) colours wires, contacts, terminals and loads. */
(function (G) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const W = [], T = [], D = {};   // wires, texts to update, element refs
  let svg = null, pick = null;

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function wire(id, d, kind) { W.push({ id, d, kind }); }
  // ---------------- static geometry (coordinates follow the drawing, viewBox 1420 x 1010)
  // power row
  wire('mainsL', 'M106,96 H145', 'L'); wire('mainsN', 'M106,126 H145', 'N');
  wire('q1L', 'M250,96 H288', 'L'); wire('q1N', 'M250,126 H288', 'N');
  wire('k0a1', 'M278,96 V230 H596', 'L'); wire('k0a2', 'M263,126 V265 H596', 'N');
  wire('invL', 'M413,96 H452', 'L'); wire('invN', 'M413,126 H452', 'N');
  wire('busL', 'M557,96 H1383', 'L'); wire('busN', 'M557,126 H1405', 'N');
  wire('vprdL', 'M787,96 V183', 'L'); wire('vprdN', 'M903,126 V183', 'N');
  wire('k1L1', 'M1037,96 V183', 'L'); wire('k1L2', 'M1085,126 V183', 'N');
  wire('k1T1', 'M1037,317 V355', 'L'); wire('k1T2', 'M1085,317 V355', 'N');
  wire('capR', 'M1037,337 H990 V480 H1215 V466', 'L'); wire('capS', 'M1162,394 H1215 V427', 'L');
  wire('k1A1', 'M1162,231 H1185', 'R'); wire('k1A2', 'M1162,269 H1185', 'N');
  // DI1 via K0 contact (yellow)
  wire('di1g', 'M624,183 V163 H65 V500', 'Y'); wire('di1', 'M624,317 V432 H105 V500', 'Y');
  // VPRD2M 15-18 -> GND / DI3 (purple)
  wire('di3g', 'M787,317 V452 H230 V500', 'S'); wire('di3', 'M826,317 V470 H281 V500', 'S');
  wire('ps1a', 'M326,547 V587', 'N'); wire('ps1b', 'M370,547 V587', 'S');
  wire('dra', 'M414,547 V587', 'N'); wire('drb', 'M458,547 V587', 'S');
  // analog
  [['t5', 675, 719], ['t4', 1029, 1073], ['t3', 1117, 1161], ['t2', 1205, 1249], ['t1', 1293, 1337]].forEach(([k, g, s]) => { wire(k + 'g', `M${g},547 V587`, 'N'); wire(k + 's', `M${s},547 V587`, 'S'); });
  wire('p2s', 'M887,547 V642', 'S'); wire('p1s', 'M985,547 V642', 'S');
  wire('p2v', 'M815,684 V710', 'D'); wire('p1v', 'M1037,684 V710', 'D'); wire('vplus', 'M105,817 V710 H1037', 'D');
  wire('agnd', 'M851,547 V595 M940,547 V595 H851 M851,595 H768 V685 H65 V817', 'N');
  // batteries
  wire('car12', 'M224,778 V817', 'D'); wire('carg', 'M268,778 V817', 'N'); wire('li72', 'M309,778 V817', 'D'); wire('lig', 'M353,778 V817', 'N');
  // control supply (HLK-40M12, drawn as "DC-AC")
  wire('hlk12', 'M105,864 V907 H193 V932', 'D'); wire('hlkg', 'M60,864 V955 H145', 'N');
  wire('hlkL', 'M279,946 H1383 V96', 'L'); wire('hlkN', 'M279,966 H1405 V126', 'N');
  wire('acin', 'M455,864 V946', 'L'); wire('acn', 'M497,864 V966', 'N');
  // relay loads
  const LOADS = [['k1coil', 'N  R1\nK1 Coil', 541, 586, 1, 532, 601], ['cond', 'Cond fan 1', 631, 675, 2, 620, 690], ['evap', 'Evap fan', 719, 763, 3, 709, 779],
    ['r4', 'spare', 807, 851, 4, 0, 0], ['sv5', 'SV5', 896, 940, 5, 885, 954], ['sv6', 'SV6', 984, 1028, 6, 973, 1043], ['sv7', 'SV7', 1072, 1117, 7, 1062, 1131],
    ['sv8', 'SV8', 1161, 1205, 8, 1150, 1219], ['chg', 'Chg relay', 1249, 1290, 9, 1239, 1309]];
  LOADS.forEach(([k, , n, r, i, x0]) => { if (x0) { wire(k + 'n', `M${n},792 V817`, 'N'); wire(k + 'r', `M${r},792 V817`, 'R'); } });

  function strip(x0, y, labels, w, id) {
    return labels.map((l, i) => `<g data-term="${id}${i}"><rect class="term" id="${id}${i}" x="${x0 + i * w}" y="${y}" width="${w}" height="47"/>` +
      `<text class="tl" x="${x0 + i * w + w / 2}" y="${y + 27}">${l.split('\n').map((s, j) => `<tspan x="${x0 + i * w + w / 2}" dy="${j ? 11 : (l.includes('\n') ? -4 : 0)}">${s}</tspan>`).join('')}</text></g>`).join('');
  }
  function box(k, x, y, w, h, title, sub, cls = '', pos = '') {
    const sy = pos === 'below' ? y + h + 13 : pos === 'above' ? y - 5 : h > 100 ? y + h / 2 + 30 : y + h - 6;
    return `<g class="cmp ${cls}" data-k="${k}" tabindex="0" role="button" aria-label="${esc(title)}"><rect class="bx" id="bx_${k}" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>` +
      `<text class="bt" x="${x + w / 2}" y="${y + (h > 50 ? h / 2 - 4 : h / 2 - 2)}">${esc(title)}</text>` +
      (sub ? `<text class="bs" x="${x + w / 2}" y="${y + (h > 50 ? h / 2 + 11 : h / 2 + 11)}">${esc(sub)}</text>` : '') +
      `<text class="st" id="st_${k}" x="${x + w / 2}" y="${sy}"></text></g>`;
  }
  const dot = (x, y) => `<circle class="tp" cx="${x}" cy="${y}" r="4.5"/>`;

  function build(el, onPick) {
    svg = el; pick = onPick;
    let s = `<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0,6 L6,0" stroke="#e0b4ad" stroke-width="1"/></pattern></defs>`;
    s += `<rect x="0" y="0" width="1420" height="1010" class="paper"/>`;
    s += `<text class="h1" x="20" y="28">Refer System 2.0 · single-phase, 1 compressor — live wiring</text><text class="sec" x="20" y="62">POWER — 230 V AC, SINGLE PHASE</text>`;
    s += `<text class="sec" x="1235" y="90">L bus</text><text class="sec" x="1235" y="119">N bus</text>`;
    s += W.map(w => `<path id="w_${w.id}" class="w ${w.kind}" d="${w.d}"/>`).join('');
    s += W.map(w => `<path id="f_${w.id}" class="fl" d="${w.d}"/>`).join('');
    s += box('mains', 20, 78, 86, 66, 'Mains', 'L / N') + box('q1', 145, 78, 105, 66, 'MCB 40A', '2 pole · Q1') + box('inv', 288, 78, 125, 66, 'Inverter', 'JM SW 8000+ 7 kVA', 'dash') + box('q2', 452, 78, 105, 66, 'MCB 25A', 'BA40250C · Q2');
    // K0
    s += box('k0', 596, 183, 134, 134, 'Contactor', '12 MNX · K0');
    s += ['L1', 'L2', 'L3'].map((l, i) => `<text class="pl" x="${624 + i * 39}" y="200">${l}</text>${dot(624 + i * 39, 183)}`).join('') + ['T1', 'T2', 'T3'].map((l, i) => `<text class="pl" x="${624 + i * 39}" y="306">${l}</text>${dot(624 + i * 39, 317)}`).join('');
    s += `<text class="pl" x="612" y="228">A1</text><text class="pl" x="612" y="270">A2</text>${dot(596, 230)}${dot(596, 265)}<line id="ct_k0" class="ct" x1="624" y1="214" x2="624" y2="286"/>`;
    // VPRD2M
    s += box('vprd', 769, 183, 172, 134, 'VPRD2M', 'Phase protection');
    s += ['L1', 'L2', 'L3', 'N'].map((l, i) => `<text class="pl" x="${787 + i * 39}" y="200">${l}</text>${dot(787 + i * 39, 183)}`).join('') + ['15', '18', '25', '26'].map((l, i) => `<text class="pl" x="${787 + i * 39}" y="306">${l}</text>${dot(787 + i * 39, 317)}`).join('');
    s += `<line id="ct_vprd" class="ct" x1="787" y1="290" x2="826" y2="290"/>`;
    // K1 + compressor
    s += box('k1', 1009, 183, 153, 134, 'Comp 1 cont.', 'MNX · K1');
    s += ['L1', 'L2', 'L3'].map((l, i) => `<text class="pl" x="${1037 + i * 48}" y="200">${l}</text>${dot(1037 + i * 48, 183)}`).join('') + ['T1', 'T2', 'T3'].map((l, i) => `<text class="pl" x="${1037 + i * 48}" y="306">${l}</text>${dot(1037 + i * 48, 317)}`).join('');
    s += `<text class="pl" x="1146" y="235">A1</text><text class="pl" x="1146" y="273">A2</text>${dot(1162, 231)}${dot(1162, 269)}<line id="ct_k1a" class="ct" x1="1037" y1="214" x2="1037" y2="286"/><line id="ct_k1b" class="ct" x1="1085" y1="214" x2="1085" y2="286"/>`;
    s += `<rect class="tag" x="1185" y="221" width="40" height="20"/><text class="pl" x="1205" y="235">R1</text><rect class="tag" x="1185" y="259" width="40" height="20"/><text class="pl" x="1205" y="273">N</text>`;
    s += box('comp', 1009, 355, 153, 57, 'Compressor 1', '') + `<text class="pl" x="1027" y="350">R</text><text class="pl" x="1095" y="350">C</text><text class="pl" x="1172" y="388">S</text>${dot(1037, 355)}${dot(1085, 355)}${dot(1162, 394)}`;
    s += box('cap', 1185, 427, 58, 39, '40 µF', 'run cap');
    s += `<text class="sec" x="124" y="331">WIRE COLOURS</text><line class="w L" x1="124" y1="350" x2="152" y2="350"/><text class="lg" x="160" y="354">Line (L), DC +</text><line class="w N" x1="312" y1="350" x2="340" y2="350"/><text class="lg" x="348" y="354">Neutral (N), DC GND</text>
      <line class="w S" x1="124" y1="369" x2="152" y2="369"/><text class="lg" x="160" y="373">Contact / sensor signal</text><line class="w R" x1="312" y1="369" x2="340" y2="369"/><text class="lg" x="348" y="373">Relay output</text>
      <text class="lg" x="124" y="395">Bright = voltage present · moving dots = current flowing · grey = dead · point at a wire for its size · click any part</text>`;
    // digital inputs strip
    s += strip(38, 500, ['GND', 'DI1', 'GND', 'DI2', 'GND', 'DI3', 'GND', 'DI4', 'GND', 'DI5', 'GND', 'DI6'], 44.17, 'di') + `<text class="sec" x="38" y="566">DIGITAL INPUTS</text>`;
    s += box('ps1', 314, 587, 69, 37, 'PS 1', '', '', 'below') + box('door', 400, 587, 70, 37, 'Door', 'Switch', '', 'below');
    s += [1, 2, 3, 4, 5, 6].map(i => `<circle id="dl${i}" class="led" cx="${38 + (2 * i - 1) * 44.17 + 22}" cy="493" r="5" data-k="di${i}"/>`).join('');
    // analog strip
    s += `<text class="sec" x="851" y="493">ANALOG INPUTS</text>` + strip(654, 500, ['GND', 'A/3', 'GND', 'A/2', 'GND', 'A/1', 'GND', 'A/0', 'GND', 'A3', 'GND', 'A2', 'GND', 'A1', 'GND', 'A0'], 44.13, 'an');
    s += box('t5', 662, 587, 70, 37, 'Temp S5', '', '', 'below') + box('t4', 1016, 587, 70, 37, 'Temp S4', '', '', 'below') + box('t3', 1105, 587, 69, 37, 'Temp S3', '', '', 'below') + box('t2', 1193, 587, 69, 37, 'Temp S2', '', '', 'below') + box('t1', 1281, 587, 69, 37, 'Temp S1', '', '', 'below');
    s += box('p2', 798, 642, 106, 42, 'Pressure sensor', '2', '', 'below') + box('p1', 952, 642, 104, 42, 'Pressure sensor', '1', '', 'below');
    s += `<text class="pl" x="877" y="636">2</text><text class="pl" x="975" y="636">2</text><text class="pl" x="826" y="702">1</text><text class="pl" x="1048" y="702">1</text>`;
    // power / battery terminals
    s += strip(38, 817, ['GND', 'V+', 'V+'], 44.33, 'pw') + strip(203, 817, ['12V', 'GND', '72V', 'GND'], 43.75, 'bt');
    s += `<g id="rext72" class="cmp" data-k="li" style="display:none"><rect x="302" y="786" width="14" height="26" class="rx"/><text class="pl" id="rext72t" x="340" y="803">Rext</text></g>`;
    s += box('car', 215, 740, 69, 38, 'Car batt', '', '', 'above') + box('li', 299, 740, 68, 38, 'Li batt', '72V', '', 'above');
    s += box('bsw', 150, 724, 112, 44, 'SW1 power', 'main board', '', 'below') + `<line id="ct_bsw" class="ct" x1="236" y1="736" x2="254" y2="736"/>`;
    s += box('hlk', 145, 932, 134, 48, 'DC-AC', 'HLK-40M12', '', 'below') + `<text class="pl" x="204" y="925">+</text><text class="pl" x="135" y="950">−</text><text class="lg" x="121" y="905">12v DC</text><text class="sec" x="20" y="1000">CONTROL SUPPLY</text>`;
    // controller AC strip + loads
    s += `<text class="sec" x="432" y="806">CONTROLLER AC</text>` + strip(432, 817, ['AC\nIN', 'N\neu', 'N', 'R1', 'N', 'R2', 'N', 'R3', 'N', 'R4', 'N', 'R5', 'N', 'R6', 'N', 'R7', 'N', 'R8', 'N', 'CO\nIN', 'CO\nOut'], 44.19, 'ac');
    LOADS.forEach(([k, lbl, , , i, x0, x1]) => {
      if (!x0) { s += `<g class="cmp" data-k="${k}"><text class="lg" x="829" y="790">spare</text><text class="st" id="st_${k}" x="829" y="750"></text></g>`; return; }
      s += box(k, x0, 755, x1 - x0, 37, lbl.split('\n')[0], lbl.split('\n')[1] || '', k === 'k1coil' ? 'dash' : '', 'above');
    });
    s += `<circle id="flow" r="0"/>`;
    el.innerHTML = s;
    if (G.WireSize) G.WireSize.attach(el, W, 'refer');
    el.querySelectorAll('[data-k]').forEach(g => {
      g.addEventListener('click', e => { e.stopPropagation(); pick(g.dataset.k); });
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(g.dataset.k); } });
    });
    el.querySelectorAll('[data-term]').forEach(g => g.addEventListener('click', () => {
      const id = g.dataset.term, n = +id.slice(2);
      if (id.startsWith('di') && n % 2) pick('di' + ((n + 1) / 2));
      else if (id.startsWith('ac') && n >= 3) pick(['k1coil', 'cond', 'evap', 'r4', 'sv5', 'sv6', 'sv7', 'sv8', 'chg'][Math.min(8, (n - 3) >> 1)]);
      else if (id.startsWith('ac')) pick('acin');
      else if (id.startsWith('bt')) pick(n < 2 ? 'car' : 'li');
      else if (id.startsWith('pw')) pick('hlk');
    }));
  }

  // ---------------- live update
  const $ = id => svg.querySelector('#' + id);
  // flow: 0 = no current, 1 = along the drawn path, -1 = against it; slow = signal-level (mA) current
  function setW(id, live, flow, slow) {
    const e = $('w_' + id), f = $('f_' + id);
    if (e) e.classList.toggle('dead', !live);
    if (f) f.setAttribute('class', 'fl' + (live && flow ? ' on' + (flow < 0 ? ' rev' : '') + (slow ? ' slow' : '') : ''));
  }
  function setBox(k, state, txt) { const b = $('bx_' + k), t = $('st_' + k); if (b) b.setAttribute('class', 'bx ' + (state || '')); if (t) t.textContent = txt ?? ''; }
  function setT(id, on, cls) { const e = $(id); if (e) e.setAttribute('class', 'term ' + (on ? (cls || 'on') : '')); }
  function contact(id, closed, x1, y1, x2c, y2c, x2o, y2o) { const e = $(id); if (!e) return; e.setAttribute('x2', closed ? x2c : x2o); e.setAttribute('y2', closed ? y2c : y2o); e.setAttribute('class', 'ct ' + (closed ? 'closed' : 'open')); }

  function update(s, selected) {
    if (!svg) return;
    const u = s.ui, R = s.relays, mainsLive = u.mains_on && u.mains_V > 0, q1Live = mainsLive && !s.q1.tripped;
    const invOut = s.src !== 'none', bus = s.VL > 0, Itot = Object.values(s.I).reduce((a, b) => a + b, 0);
    const F = (c, d = 1) => c ? d : 0, compOn = bus && s.k1 && (s.comp_run || s.comp_start_t !== null), conv = bus && s.ctrl_on;
    const mainsFeed = q1Live && s.src.startsWith('mains');
    setW('mainsL', mainsLive, F(q1Live)); setW('mainsN', mainsLive, F(q1Live, -1));
    setW('q1L', q1Live, F(q1Live)); setW('q1N', q1Live, F(q1Live, -1));
    setW('k0a1', q1Live, F(q1Live), true); setW('k0a2', q1Live, F(q1Live, -1), true);
    setW('invL', invOut, F(bus && mainsFeed)); setW('invN', invOut, F(bus && mainsFeed, -1));
    setW('busL', bus, F(bus)); setW('busN', bus, F(bus, -1));
    setW('vprdL', bus, F(bus), true); setW('vprdN', bus, F(bus, -1), true);
    setW('k1L1', bus, F(compOn)); setW('k1L2', bus, F(compOn, -1));
    setW('k1T1', bus && s.k1, F(compOn)); setW('k1T2', bus && s.k1, F(compOn, -1)); setW('capR', bus && s.k1, F(compOn)); setW('capS', bus && s.k1, F(compOn, -1));
    setW('k1A1', bus && R[0], F(bus && R[0], -1), true); setW('k1A2', bus, F(bus && R[0]), true);
    setW('hlkL', bus, F(conv, -1)); setW('hlkN', bus, F(conv)); setW('acin', bus, F(bus && s.acin_I > 0, -1)); setW('acn', bus, F(bus && s.acin_I > 0));
    // digital inputs: about 9.5 mA out of the DI pin, through the closed contact, back to its GND pin
    const twelve = s.ctrl_on, d = i => twelve && s.di[i];
    setW('di1g', twelve, F(d(1)), true); setW('di1', d(1), F(d(1), -1), true);
    setW('di3g', twelve, F(d(3)), true); setW('di3', d(3), F(d(3), -1), true);
    setW('ps1a', twelve, F(d(4), -1), true); setW('ps1b', d(4), F(d(4)), true); setW('dra', twelve, F(d(5), -1), true); setW('drb', d(5), F(d(5)), true);
    // control supply: converter 12 V DC out -> V+ terminal (main board), board GND -> converter minus
    setW('hlk12', !!s.conv_ok, F(twelve, -1)); setW('hlkg', !!s.conv_ok, F(twelve));
    // analog: 4-20 mA loops V+ -> sensor -> A/0, A/1 shunt -> GND; thermistor current pin -> GND
    const p1 = twelve && s.press[1] !== null, p2 = twelve && s.press[2] !== null;
    setW('vplus', twelve, F(p1 || p2), true); setW('p1v', twelve, F(p1, -1), true); setW('p2v', twelve, F(p2, -1), true);
    setW('p1s', p1, F(p1, -1), true); setW('p2s', p2, F(p2, -1), true); setW('agnd', twelve, F(p1 || p2), true);
    for (const k of ['t1', 't2', 't3', 't4', 't5']) { const ok = twelve && s.temps[+k[1]] > -900; setW(k + 'g', twelve, F(ok, -1), true); setW(k + 's', ok, F(ok), true); }
    // battery sense dividers draw a small current whenever the battery is connected
    const car = (u.car_V || 0) > 0, li = (s.li_V || 0) > 0;
    setW('car12', true, F(car), true); setW('carg', true, F(car, -1), true); setW('li72', true, F(li), true); setW('lig', true, F(li, -1), true);
    const loadKeys = ['k1coil', 'cond', 'evap', 'r4', 'sv5', 'sv6', 'sv7', 'sv8', 'chg'];
    loadKeys.forEach((k, i) => { const live = bus && R[i] && (k !== 'chg' || s.chg_on), on = live && (s.relay_I[i + 1] || 0) > 0; setW(k + 'r', live, F(on, -1), k === 'k1coil'); setW(k + 'n', bus, F(on), k === 'k1coil'); });
    // boxes
    setBox('mains', mainsLive ? 'ok' : 'bad', mainsLive ? u.mains_V + ' V' : 'OFF');
    setBox('q1', s.q1.tripped ? 'bad' : 'ok', s.q1.tripped ? 'TRIPPED' : 'closed');
    const inv = s.src.startsWith('mains') ? 'bypass' : s.src.startsWith('inverter') ? 'battery' : 'OFF';
    setBox('inv', inv === 'OFF' ? 'bad' : inv === 'battery' ? 'wr' : (s.cmp && !s.cmp.okStart ? 'bad' : 'ok'), inv + (inv === 'battery' ? ' ' + s.li_V.toFixed(0) + ' V' : '') + (s.cmp && !s.cmp.okStart ? ' · ✗ too small' : ''));
    setBox('q2', s.q2.tripped ? 'bad' : 'ok', s.q2.tripped ? 'TRIPPED' : `closed · ${Itot.toFixed(1)} A`);
    setBox('k0', s.k0 ? 'ok' : 'wr', s.k0 ? 'coil ON · closed' : 'open');
    contact('ct_k0', s.k0, 624, 214, 624, 286, 646, 280);
    setBox('vprd', s.vprd_ok ? 'ok' : 'bad', s.vprd_ok ? `OK · ${s.VL.toFixed(0)} V` : (s.VL > 0 ? `TRIP · ${s.VL.toFixed(0)} V` : 'no supply'));
    contact('ct_vprd', s.vprd_ok, 787, 290, 826, 290, 820, 274);
    setBox('k1', s.k1 ? 'ok' : (R[0] ? 'bad' : ''), s.k1 ? 'closed' : (R[0] ? 'R1 ON, not closed!' : 'open'));
    contact('ct_k1a', s.k1, 1037, 214, 1037, 286, 1059, 280); contact('ct_k1b', s.k1, 1085, 214, 1085, 286, 1107, 280);
    const cI = s.I['Compressor (K1 contacts)'] || 0, cst = s.comp_run ? 'RUNNING' : s.comp_start_t !== null ? 'STARTING' : (s.t < s.comp_ol_until ? 'OVERLOAD' : 'OFF');
    setBox('comp', cst === 'RUNNING' ? 'ok' : cst === 'STARTING' ? 'wr' : cst === 'OVERLOAD' ? 'bad' : '', cst + (cI ? ` · ${cI.toFixed(1)} A` : ''));
    setBox('cap', s.k1 && bus ? 'ok' : '', '');
    setBox('ps1', s.di[4] ? 'ok' : 'bad', s.di[4] ? 'closed' : 'OPEN');
    setBox('door', s.di[5] ? 'ok' : 'bad', s.di[5] ? 'closed' : 'OPEN');
    for (let i = 1; i <= 6; i++) { const e = $('dl' + i); if (e) e.setAttribute('class', 'led ' + (s.di[i] ? 'on' : '') + (s.force_di[i] !== null ? ' forced' : '')); setT('di' + (2 * i - 1), s.di[i]); }
    for (let i = 1; i <= 5; i++) { const v = s.temps[i]; setBox('t' + i, v <= -900 ? 'bad' : (s.force_t[i] !== null ? 'wr' : ''), v <= -900 ? 'FAIL' : `${(+v).toFixed(1)} °C`); }
    for (const i of [1, 2]) { const v = s.press[i]; setBox('p' + i, v === null ? 'bad' : (s.force_p[i] !== null ? 'wr' : ''), v === null ? 'absent' : `${(+v).toFixed(1)} bar`); }
    [['an1', 5], ['an11', 3], ['an13', 2], ['an15', 1], ['an9', 4]].forEach(([id, i]) => setT(id, s.temps[i] > -900, 'sig'));
    setT('an7', s.press[1] !== null, 'sig'); setT('an5', s.press[2] !== null, 'sig');
    const rx = $('rext72'); if (rx) { rx.style.display = u.ext72 ? '' : 'none'; const tt = $('rext72t'); if (tt) tt.textContent = u.ext72_k + 'k'; }
    setBox('car', '', u.car_V.toFixed(1) + ' V'); { const se = s.sense || {}; const lt = se.lowTrip || 68; const sub = document.querySelector('#bx_li ~ .bs'); if (sub) sub.textContent = (u.batt_sys || 72) + 'V';
      setBox('li', se.sat || se.ropen ? 'bad' : s.li_V < lt || (se.prop && Math.abs(se.errPct) > 1) ? 'wr' : '', s.li_V.toFixed(1) + ' V' + (se.prop ? ` (fw ${se.fw72.toFixed(1)})` : Math.abs(se.fw72 - s.li_V) > 0.5 ? ` (fw ${se.fw72.toFixed(0)})` : '')); }
    setBox('hlk', s.conv_ok ? 'ok' : 'bad', s.conv_ok ? (s.ctrl_on ? `12 V · ${s.I12.toFixed(2)} A` : '12 V · no load') : 'OFF');
    { const on = s.ui.board_sw !== 0; setBox('bsw', on ? (s.ctrl_on ? 'ok' : '') : 'wr', on ? (s.ctrl_on ? 'ON · board running' : 'ON · no 12 V') : 'OFF · board off');
      contact('ct_bsw', on, 236, 736, 254, 736, 250, 726); }
    setT('pw1', s.ctrl_on, 'dc'); setT('pw2', s.ctrl_on, 'dc'); setT('bt0', true, 'dc'); setT('bt2', true, 'dc');
    setT('ac0', bus, 'acl'); setT('ac1', bus, 'acn');
    loadKeys.forEach((k, i) => {
      const on = R[i], I = s.relay_I[i + 1] || 0, cell = 'ac' + (3 + 2 * i);
      setT(cell, on, I > 5 ? 'hot' : 'ry');
      let st = on ? (I ? `${I.toFixed(2)} A` : 'ON') : '', cls = on ? 'ok' : '';
      if (k === 'cond' && on && s.finj.cond_fan_fail) { st = 'FAILED'; cls = 'bad'; }
      if (k === 'evap' && on && s.finj.evap_fan_fail) { st = 'FAILED'; cls = 'bad'; }
      if (k === 'chg' && on && !s.chg_on) { st = 'NO SUPPLY'; cls = 'bad'; }
      if (k === 'r4') { const t = $('st_r4'); if (t) { t.textContent = on ? 'R4 ON → nothing!' : ''; t.setAttribute('class', 'st ' + (on ? 'warnt' : '')); } return; }
      if (k === 'k1coil' && on && !s.k1) { st = 'coil, K1 open'; cls = 'bad'; }
      setBox(k, cls, st);
    });
    svg.querySelectorAll('.cmp').forEach(g => g.classList.toggle('sel', g.dataset.k === selected));
  }
  const api = { build, update, wires: W };
  if (typeof module !== 'undefined') module.exports = api; else G.Wiring = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
