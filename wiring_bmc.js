/* wiring_bmc.js - live wiring diagram, layout and order as "3-phase BMC panel · 2 compressor" (Drg MR-2C-WD-01 Rev B).
   build(svgEl, onPick) draws it once; update(sim) colours wires, contacts, terminals and loads. */
(function (G) {
  'use strict';
  const W = [], D = {};
  let svg = null, pick = null;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function wire(id, d, kind) { W.push({ id, d, kind }); }
  // ---------------- static geometry (viewBox 1420 x 1010)
  // mains bus R Y B N
  [['mR', 92, 'L'], ['mY', 104, 'L2'], ['mB', 116, 'L3'], ['mN', 128, 'N']].forEach(([k, y, c]) => wire(k, `M106,${y} H500`, c));
  wire('k0R', 'M123,92 V190', 'L'); wire('k0Y', 'M170,104 V190', 'L2'); wire('k0B', 'M217,116 V190', 'L3');
  wire('vpR', 'M335,92 V190', 'L'); wire('vpY', 'M370,104 V190', 'L2'); wire('vpB', 'M405,116 V190', 'L3'); wire('vpN', 'M445,128 V190', 'N');
  // K0 coil: L3 -> VPRD 18 -> 15 -> K0 A1, A2 -> N
  wire('k0feed', 'M490,116 V352 H370 V320', 'L3'); wire('k0a1', 'M335,320 V340 H265 V235 H245', 'L3'); wire('k0a2', 'M245,280 H287 V128', 'N');
  // K0 -> inverter -> MCB 25A
  wire('invR', 'M123,320 V380', 'L'); wire('invY', 'M170,320 V380', 'L2'); wire('invB', 'M217,320 V380', 'L3');
  wire('ioR', 'M245,392 H565 V320', 'L'); wire('ioY', 'M245,404 H605 V320', 'L2'); wire('ioB', 'M245,416 H645 V320', 'L3'); wire('ioN', 'M245,428 H685 V320', 'N');
  // MCB 25A top -> load bus -> K1, K2
  wire('bR', 'M565,190 V150 H1140', 'L'); wire('bY', 'M605,190 V162 H1140', 'L2'); wire('bB', 'M645,190 V174 H1140', 'L3'); wire('bN', 'M685,190 V140 H1405 V966 H497 V864', 'N');
  [['1', 785], ['2', 1025]].forEach(([n, x]) => {
    wire('k' + n + 'R', `M${x},150 V190`, 'L'); wire('k' + n + 'Y', `M${x + 45},162 V190`, 'L2'); wire('k' + n + 'B', `M${x + 90},174 V190`, 'L3');
    wire('m' + n + 'R', `M${x},320 V355`, 'L'); wire('m' + n + 'Y', `M${x + 45},320 V355`, 'L2'); wire('m' + n + 'B', `M${x + 90},320 V355`, 'L3');
    wire('k' + n + 'A1', `M${x + 125},235 H${x + 148}`, 'R'); wire('k' + n + 'A2', `M${x + 125},270 H${x + 148}`, 'N');
  });
  wire('acL', 'M1140,150 H1385 V946 H455 V864', 'L'); wire('coOut', 'M1337,946 V864', 'L');
  // DI: VPRD 28 -> DI1 + DI3, VPRD 25 -> DI GND, MCB 5A aux -> DI2
  wire('di1', 'M445,320 V440 H104 V500', 'S'); wire('di3', 'M281,440 V500', 'S');
  wire('dig', 'M405,320 V455 H60 V500 M237,455 V500', 'N');
  wire('di2', 'M1275,262 V448 H192 V500', 'S'); wire('di2g', 'M1315,262 V462 H148 V500', 'N');
  wire('ps1a', 'M326,547 V587', 'N'); wire('ps1b', 'M370,547 V587', 'S'); wire('ps2a', 'M414,547 V587', 'N'); wire('ps2b', 'M458,547 V587', 'S');
  // analog
  [['t5', 675, 719], ['t4', 1029, 1073], ['t3', 1117, 1161], ['t2', 1205, 1249], ['t1', 1293, 1337]].forEach(([k, g, s]) => { wire(k + 'g', `M${g},547 V587`, 'N'); wire(k + 's', `M${s},547 V587`, 'S'); });
  wire('p1s', 'M985,547 V642', 'S'); wire('p1v', 'M1004,684 V712', 'D'); wire('vplus', 'M105,817 V712 H1004', 'D');
  wire('agnd', 'M941,547 V700 H65 V817', 'N');
  // control supply
  wire('v12', 'M224,817 V800 H128 V817', 'D'); wire('g12', 'M268,817 V806 H65', 'N');
  wire('hlk12', 'M105,864 V907 H193 V932', 'D'); wire('hlkg', 'M60,864 V955 H145', 'N');
  wire('hlkL', 'M455,946 H279', 'L'); wire('hlkN', 'M497,966 H279', 'N');
  wire('acin', 'M455,864 V946', 'L'); wire('acn', 'M497,864 V966', 'N');
  // relay loads [key, label, N x, R x, relay, box x0, box x1]
  const LOADS = [['k1coil', 'K1 coil', 541, 586, 1, 532, 601], ['fan1', 'Fan 1', 631, 675, 2, 620, 690], ['k2coil', 'K2 coil', 719, 763, 3, 709, 779],
    ['fan2', 'Fan 2', 807, 851, 4, 797, 867], ['sv5', 'SV5', 896, 940, 5, 885, 954], ['sv6', 'SV6', 984, 1028, 6, 973, 1043], ['sv7', 'SV7', 1072, 1117, 7, 1062, 1131],
    ['sv8', 'SV8', 1161, 1205, 8, 1150, 1219]];
  LOADS.forEach(([k, , n, r]) => { wire(k + 'n', `M${n},792 V817`, 'N'); wire(k + 'r', `M${r},792 V817`, 'R'); });
  wire('agn', 'M1249,792 V817', 'N'); wire('agr', 'M1293,792 V817', 'R');
  wire('agtA', 'M1352,718 V742 H1300 V755', 'R'); wire('agtB', 'M1385,718 V806 H1337 V817', 'L');

  function strip(x0, y, labels, w, id) {
    return labels.map((l, i) => `<g data-term="${id}${i}"><rect class="term" id="${id}${i}" x="${x0 + i * w}" y="${y}" width="${w}" height="47"/>` +
      `<text class="tl" x="${x0 + i * w + w / 2}" y="${y + 27}">${l.split('\n').map((s, j) => `<tspan x="${x0 + i * w + w / 2}" dy="${j ? 11 : (l.includes('\n') ? -4 : 0)}">${s}</tspan>`).join('')}</text></g>`).join('');
  }
  function box(k, x, y, w, h, title, sub, cls = '', pos = '') {
    const sy = pos === 'below' ? y + h + 13 : pos === 'above' ? y - 5 : h > 100 ? y + h - 26 : y + h - 6;
    return `<g class="cmp ${cls}" data-k="${k}" tabindex="0" role="button" aria-label="${esc(title)}"><rect class="bx" id="bx_${k}" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>` +
      `<text class="bt" x="${x + w / 2}" y="${y + (h > 50 ? h / 2 - 4 : h / 2 - 2)}">${esc(title)}</text>` +
      (sub ? `<text class="bs" x="${x + w / 2}" y="${y + h / 2 + 11}">${esc(sub)}</text>` : '') +
      `<text class="st" id="st_${k}" x="${x + w / 2}" y="${sy}"></text></g>`;
  }
  const dot = (x, y) => `<circle class="tp" cx="${x}" cy="${y}" r="4.5"/>`;
  const pins = (xs, y, labels, dy) => xs.map((x, i) => `<text class="pl" x="${x}" y="${y + dy}">${labels[i]}</text>${dot(x, y)}`).join('');

  function build(el, onPick) {
    svg = el; pick = onPick;
    let s = `<rect x="0" y="0" width="1420" height="1010" class="paper"/>`;
    s += `<text class="h1" x="20" y="28">3-phase BMC panel · 2 compressor — live wiring</text><text class="sec" x="20" y="62">POWER CIRCUIT — 400 V 3-PHASE (R Y B N)</text>`;
    s += `<line class="w L" x1="760" y1="24" x2="788" y2="24"/><text class="lg" x="794" y="28">L1/R</text><line class="w L2" x1="842" y1="24" x2="870" y2="24"/><text class="lg" x="876" y="28">L2/Y</text><line class="w L3" x1="924" y1="24" x2="952" y2="24"/><text class="lg" x="958" y="28">L3/B</text><line class="w N" x1="1006" y1="24" x2="1034" y2="24"/><text class="lg" x="1040" y="28">N, GND</text><line class="w S" x1="1100" y1="24" x2="1128" y2="24"/><text class="lg" x="1134" y="28">signal</text><line class="w R" x1="1186" y1="24" x2="1214" y2="24"/><text class="lg" x="1220" y="28">relay output</text>`;
    s += `<text class="lg" x="760" y="48">Bright = voltage present · moving dots = current flowing (direction of flow) · grey = dead · point at a wire for its size · click any part</text>`;
    s += W.map(w => `<path id="w_${w.id}" class="w ${w.kind}" d="${w.d}"/>`).join('');
    s += W.map(w => `<path id="f_${w.id}" class="fl" d="${w.d}"/>`).join('');
    s += box('mains', 20, 78, 86, 62, 'Mains', 'R Y B N', '', 'below');
    s += box('k0', 95, 190, 150, 130, 'Main contactor', '25 MNX · K0') + pins([123, 170, 217], 190, ['L1', 'L2', 'L3'], 17) + pins([123, 170, 217], 320, ['T1', 'T2', 'T3'], -11);
    s += `<text class="pl" x="230" y="231">A1</text><text class="pl" x="230" y="284">A2</text>${dot(245, 235)}${dot(245, 280)}`;
    s += [123, 170, 217].map((x, i) => `<line id="ct_k0${i}" class="ct" x1="${x}" y1="214" x2="${x}" y2="258"/>`).join('');
    s += box('vprd', 315, 190, 160, 130, 'VPRD2M', 'Phase protection') + pins([335, 370, 405, 445], 190, ['L1', 'L2', 'L3', 'N'], 17) + pins([335, 370, 405, 445], 320, ['15', '18', '25', '28'], -11);
    s += `<line id="ct_vp1" class="ct" x1="335" y1="268" x2="370" y2="268"/><line id="ct_vp2" class="ct" x1="405" y1="268" x2="445" y2="268"/>`;
    s += box('inv', 95, 380, 150, 56, 'Inverter', 'external · 3φ out', 'dash');
    s += box('q2', 545, 190, 155, 130, 'MCB 25A', '4 pole') + pins([565, 605, 645, 685], 190, ['R', 'Y', 'B', 'N'], 17) + pins([565, 605, 645, 685], 320, ['', '', '', ''], -11);
    [['1', 760, 'Comp 1 cont.', '18 MNX · K1', 'R1'], ['2', 1000, 'Comp 2 cont.', '18 MNX · K2', 'R3']].forEach(([n, x, t, sub, tag]) => {
      s += box('k' + n, x, 190, 155, 130, t, sub) + pins([x + 25, x + 70, x + 115], 190, ['L1', 'L2', 'L3'], 17) + pins([x + 25, x + 70, x + 115], 320, ['T1', 'T2', 'T3'], -11);
      s += `<text class="pl" x="${x + 140}" y="231">A1</text><text class="pl" x="${x + 140}" y="274">A2</text>${dot(x + 155, 235)}${dot(x + 155, 270)}`;
      s += [0, 1, 2].map(i => `<line id="ct_k${n}${i}" class="ct" x1="${x + 25 + i * 45}" y1="214" x2="${x + 25 + i * 45}" y2="258"/>`).join('');
      s += `<rect class="tag" x="${x + 148}" y="225" width="36" height="20"/><text class="pl" x="${x + 166}" y="239">${tag}</text><rect class="tag" x="${x + 148}" y="260" width="36" height="20"/><text class="pl" x="${x + 166}" y="274">N</text>`;
      s += box('comp' + n, x, 355, 155, 50, 'Comp ' + n, 'Motor 3φ', '', 'below');
    });
    s += box('mcb5', 1240, 190, 100, 72, 'MCB', '5A · aux') + `<text class="pl" x="1275" y="254">C</text><text class="pl" x="1315" y="254">C</text>${dot(1275, 262)}${dot(1315, 262)}<line id="ct_mcb5" class="ct" x1="1275" y1="240" x2="1315" y2="240"/>`;
    // digital inputs
    s += strip(38, 500, ['GND', 'DI1', 'GND', 'DI2', 'GND', 'DI3', 'GND', 'DI4', 'GND', 'DI5', 'GND', 'DI6'], 44.17, 'di') + `<text class="sec" x="38" y="566">DIGITAL INPUTS</text>`;
    s += box('ps1', 314, 587, 69, 37, 'PS 1', '', '', 'below') + box('ps2', 402, 587, 69, 37, 'PS 2', '', '', 'below');
    s += [1, 2, 3, 4, 5, 6].map(i => `<circle id="dl${i}" class="led" cx="${38 + (2 * i - 1) * 44.17 + 22}" cy="493" r="5" data-k="di${i}"/>`).join('');
    // analog
    s += `<text class="sec" x="851" y="493">ANALOG INPUTS</text>` + strip(654, 500, ['GND', 'A/3', 'GND', 'A/2', 'GND', 'A/1', 'GND', 'A/0', 'GND', 'A3', 'GND', 'A2', 'GND', 'A1', 'GND', 'A0'], 44.13, 'an');
    s += box('t5', 662, 587, 70, 37, 'Temp S5', '', '', 'below') + box('t4', 1016, 587, 70, 37, 'Temp S4', '', '', 'below') + box('t3', 1105, 587, 69, 37, 'Temp S3', '', '', 'below') + box('t2', 1193, 587, 69, 37, 'Temp S2', '', '', 'below') + box('t1', 1281, 587, 69, 37, 'Temp S1', '', '', 'below');
    s += box('p1', 940, 642, 116, 42, 'Pressure sensor', '', '', 'below') + `<text class="pl" x="975" y="636">2</text><text class="pl" x="1015" y="702">1</text>`;
    // supply terminals + converter
    s += strip(38, 817, ['GND', 'V+', 'V+'], 44.33, 'pw') + strip(203, 817, ['12V', 'GND', '72V', 'GND'], 43.75, 'bt') + `<text class="lg" x="310" y="878">72V not used</text>`;
    s += box('bsw', 150, 724, 112, 44, 'SW1 power', 'main board', '', 'below') + `<line id="ct_bsw" class="ct" x1="236" y1="736" x2="254" y2="736"/>`;
    s += box('hlk', 145, 932, 134, 48, 'AC-DC Convt.', '230 V AC → 12 V DC', '', 'below') + `<text class="pl" x="204" y="925">+</text><text class="pl" x="135" y="950">−</text><text class="sec" x="20" y="1000">CONTROL SUPPLY</text>`;
    // controller AC + loads
    s += `<text class="sec" x="432" y="806">CONTROLLER AC</text>` + strip(432, 817, ['AC\nIN', 'N\neu', 'N', 'R1', 'N', 'R2', 'N', 'R3', 'N', 'R4', 'N', 'R5', 'N', 'R6', 'N', 'R7', 'N', 'R8', 'N', 'CO\nIN', 'CO\nOut'], 44.19, 'ac');
    LOADS.forEach(([k, lbl, , , , x0, x1]) => { s += box(k, x0, 755, x1 - x0, 37, lbl, '', k.endsWith('coil') ? 'dash' : '', 'above'); });
    s += box('agit', 1238, 755, 70, 37, 'AGT', 'agitator', '', 'above') + box('agtsw', 1330, 682, 70, 36, 'AGT sw', '', '', 'above');
    el.innerHTML = s;
    if (G.WireSize) G.WireSize.attach(el, W, 'bmc');
    el.querySelectorAll('[data-k]').forEach(g => {
      g.addEventListener('click', e => { e.stopPropagation(); pick(g.dataset.k); });
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(g.dataset.k); } });
    });
    el.querySelectorAll('[data-term]').forEach(g => g.addEventListener('click', () => {
      const id = g.dataset.term, n = +id.slice(2);
      if (id.startsWith('di') && n % 2) pick('di' + ((n + 1) / 2));
      else if (id.startsWith('ac') && n >= 3 && n <= 18) pick(['k1coil', 'fan1', 'k2coil', 'fan2', 'sv5', 'sv6', 'sv7', 'sv8'][Math.min(7, (n - 3) >> 1)]);
      else if (id.startsWith('ac') && n >= 19) pick('agit');
      else if (id.startsWith('ac')) pick('acin');
      else if (id.startsWith('pw') || id.startsWith('bt')) pick('hlk');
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
  function contact(id, closed, dx, dy) { const e = $(id); if (!e) return; const x1 = +e.getAttribute('x1'), y1 = +e.getAttribute('y1');
    if (!e.dataset.x2) { e.dataset.x2 = e.getAttribute('x2'); e.dataset.y2 = e.getAttribute('y2'); }
    e.setAttribute('x2', closed ? e.dataset.x2 : x1 + dx); e.setAttribute('y2', closed ? e.dataset.y2 : (+e.dataset.y2) - dy); e.setAttribute('class', 'ct ' + (closed ? 'closed' : 'open')); }

  function update(s, selected) {
    if (!svg) return;
    const u = s.ui, R = s.relays, fi = s.finj, Vm = u.mains_on ? u.mains_V : 0, ph = s.mainsPh || [Vm, Vm, fi.phase_loss ? 0 : Vm];
    const inv = s.src !== 'none', bus = s.VL > 0, F = (c, d = 1) => c ? d : 0;
    const cpOn = s.cp.map(C => C.k && (C.run || C.start_t !== null)), anyComp = cpOn[0] || cpOn[1];
    const k0coil = s.vprd_ok && ph[2] > 0, mainsFeed = s.k0 && s.src.startsWith('mains');
    // mains: VPRD2M + K0 coil always draw; phases into the inverter only through K0
    ph.forEach((v, i) => setW(['mR', 'mY', 'mB'][i], v > 0, F(v > 0)));
    setW('mN', Vm > 0, F(Vm > 0, -1));
    ['vpR', 'vpY', 'vpB'].forEach((w, i) => setW(w, ph[i] > 0, F(ph[i] > 0), true)); setW('vpN', Vm > 0, F(Vm > 0, -1), true);
    ['k0R', 'k0Y', 'k0B'].forEach((w, i) => setW(w, ph[i] > 0, F(mainsFeed && ph[i] > 0)));
    setW('k0feed', ph[2] > 0, F(k0coil), true); setW('k0a1', k0coil, F(k0coil), true); setW('k0a2', Vm > 0, F(k0coil), true);
    ['invR', 'invY', 'invB'].forEach((w, i) => setW(w, s.k0 && ph[i] > 0, F(mainsFeed && ph[i] > 0)));
    // inverter out -> MCB 25A -> load bus. R carries the controller + converter + relay loads; Y/B only the compressors
    ['ioR', 'bR'].forEach(w => setW(w, inv && (w === 'ioR' || bus), F(bus)));
    ['ioY', 'ioB', 'bY', 'bB'].forEach(w => setW(w, inv && (w[0] === 'i' || bus), F(bus && anyComp)));
    setW('ioN', inv, F(bus, -1)); setW('bN', bus, F(bus, -1));
    [0, 1].forEach(i => {
      const n = i + 1, C = s.cp[i], coil = bus && R[i * 2];
      ['R', 'Y', 'B'].forEach(p => { setW('k' + n + p, bus, F(bus && cpOn[i])); setW('m' + n + p, bus && C.k, F(bus && cpOn[i])); });
      setW('k' + n + 'A1', coil, F(coil, -1), true); setW('k' + n + 'A2', bus, F(coil), true);
    });
    // controller AC: L to AC IN and CO Out, converter input
    setW('acL', bus, F(bus)); setW('acin', bus, F(bus, -1)); setW('hlkL', bus, F(bus && s.ctrl_on)); setW('hlkN', bus, F(bus && s.ctrl_on, -1)); setW('acn', bus, F(bus));
    const agRelay = bus && R[8] && s.agit_on, agSw = bus && u.agt_switch && s.agit_on;
    setW('coOut', bus, F(agRelay || agSw));
    setW('agr', bus && (R[8] || u.agt_switch), F(agRelay, -1)); setW('agn', bus, F(bus && s.agit_on));
    setW('agtA', bus && u.agt_switch, F(agSw)); setW('agtB', bus, F(agSw, -1));
    const lk = ['k1coil', 'fan1', 'k2coil', 'fan2', 'sv5', 'sv6', 'sv7', 'sv8'];
    lk.forEach((k, i) => { const on = bus && R[i] && (s.relay_I[i + 1] || 0) > 0; setW(k + 'r', bus && R[i], F(on, -1), k.endsWith('coil')); setW(k + 'n', bus, F(on), k.endsWith('coil')); });
    // control supply: converter 12 V DC out -> V+ terminal (main board), board GND -> converter minus
    const tw = s.ctrl_on;
    setW('hlk12', !!s.conv_ok, F(tw, -1)); setW('hlkg', !!s.conv_ok, F(tw));
    setW('v12', tw, F(tw, -1), true); setW('g12', tw, F(tw), true);
    // digital inputs: board sends about 9.5 mA out of the DI pin, through the closed contact, back to its GND pin
    const d = i => tw && s.di[i];
    setW('di1', d(1) || d(3), F(d(1) || d(3), -1), true); setW('di3', d(3), F(d(3), -1), true); setW('dig', tw, F(d(1) || d(3)), true);
    setW('di2', d(2), F(d(2), -1), true); setW('di2g', tw, F(d(2)), true);
    setW('ps1b', d(4), F(d(4)), true); setW('ps1a', tw, F(d(4), -1), true); setW('ps2b', d(5), F(d(5)), true); setW('ps2a', tw, F(d(5), -1), true);
    // analog: thermistor current from the pin to GND; 4-20 mA loop V+ -> sensor -> A/0 shunt -> GND
    for (const k of ['t1', 't2', 't3', 't4', 't5']) { const ok = tw && s.temps[+k[1]] > -900; setW(k + 's', ok, F(ok), true); setW(k + 'g', tw, F(ok, -1), true); }
    const pl = tw && s.press[1] !== null;
    setW('vplus', tw, F(pl), true); setW('p1v', tw, F(pl, -1), true); setW('p1s', pl, F(pl, -1), true); setW('agnd', tw, F(pl), true);
    // boxes
    const mOk = ph.every(v => v > 0);
    setBox('mains', !Vm ? 'bad' : mOk && !fi.phase_reversal ? 'ok' : 'wr', !Vm ? 'OFF' : ph.some(v => !v) ? 'phase ' + ph.map((v, i) => v ? '' : 'RYB'[i]).join('') + ' off' : fi.phase_reversal ? 'sequence reversed' : `${Vm} V / ${Math.round(Vm * 1.732)} V`);
    setBox('k0', s.k0 ? 'ok' : 'wr', s.k0 ? 'closed' : 'open');
    [0, 1, 2].forEach(i => contact('ct_k0' + i, s.k0, 20, 6));
    setBox('vprd', s.vprd_ok ? 'ok' : (Vm ? 'bad' : ''), s.vprd_ok ? 'healthy' : (Vm ? 'TRIP / delay' : 'no supply'));
    contact('ct_vp1', s.vprd_ok, -6, 16); contact('ct_vp2', s.vprd_ok, -6, 16);
    const invs = s.src.startsWith('mains') ? 'mains through' : s.src.startsWith('inverter') ? 'ON BATTERY' : 'OFF';
    setBox('inv', invs === 'OFF' ? 'bad' : invs === 'ON BATTERY' ? 'wr' : (s.cmp && !s.cmp.okStart ? 'bad' : 'ok'), invs + (s.cmp && !s.cmp.okStart ? ' · ✗ too small' : ''));
    setBox('q2', s.q2.tripped ? 'bad' : 'ok', s.q2.tripped ? 'TRIPPED' : `closed · ${Math.max(...s.Iph).toFixed(1)} A`);
    [0, 1].forEach(i => {
      const n = i + 1, C = s.cp[i], ri = i * 2;
      setBox('k' + n, C.k ? 'ok' : (R[ri] ? 'bad' : ''), C.k ? 'closed' : (R[ri] ? `R${ri + 1} ON, open!` : 'open'));
      [0, 1, 2].forEach(j => contact(`ct_k${n}${j}`, C.k, 20, 6));
      const cI = s.I[`Compressor ${n} (K${n}, per phase)`] || 0, st = C.run ? 'RUNNING' : C.start_t !== null ? 'STARTING' : (s.t < C.ol_until ? 'OVERLOAD' : 'OFF');
      setBox('comp' + n, st === 'RUNNING' ? (s.mode[i] === 'hot' || s.mode[i] === 'noflow' ? 'bad' : 'ok') : st === 'STARTING' ? 'wr' : st === 'OVERLOAD' ? 'bad' : '', st + (cI ? ` · ${cI.toFixed(1)} A` : '') + (C.run && s.mode[i] ? ` · ${s.mode[i] === 'storage' ? 'cond → ice bank' : s.mode[i] === 'air' ? 'air cond' : s.mode[i] === 'hot' ? 'NO COND' : 'NO FLOW'}` : ''));
    });
    setBox('mcb5', s.di[2] ? 'ok' : 'bad', s.di[2] ? 'ON' : 'TRIPPED');
    contact('ct_mcb5', !fi.mcb5_trip, 0, 14);
    setBox('ps1', s.di[4] ? 'ok' : 'bad', s.di[4] ? 'closed' : 'OPEN'); setBox('ps2', s.di[5] ? 'ok' : 'bad', s.di[5] ? 'closed' : 'OPEN');
    for (let i = 1; i <= 6; i++) { const e = $('dl' + i); if (e) e.setAttribute('class', 'led ' + (s.di[i] ? 'on' : '') + (s.force_di[i] !== null ? ' forced' : '')); setT('di' + (2 * i - 1), s.di[i]); }
    for (let i = 1; i <= 5; i++) { const v = s.temps[i]; setBox('t' + i, v <= -900 ? 'bad' : (s.force_t[i] !== null ? 'wr' : ''), v <= -900 ? 'FAIL' : `${(+v).toFixed(1)} °C`); }
    { const v = s.press[1]; setBox('p1', v === null ? 'bad' : (s.force_p[1] !== null ? 'wr' : ''), v === null ? 'absent' : `${(+v).toFixed(1)} bar`); }
    [['an1', 5], ['an9', 4], ['an11', 3], ['an13', 2], ['an15', 1]].forEach(([id, i]) => setT(id, s.temps[i] > -900, 'sig'));
    setT('an7', s.press[1] !== null, 'sig');
    setBox('hlk', s.conv_ok ? 'ok' : 'bad', s.conv_ok ? (s.ctrl_on ? `12 V · ${s.I12.toFixed(2)} A` : '12 V · no load') : 'OFF');
    { const on = s.ui.board_sw !== 0; setBox('bsw', on ? (s.ctrl_on ? 'ok' : '') : 'wr', on ? (s.ctrl_on ? 'ON · board running' : 'ON · no 12 V') : 'OFF · board off');
      contact('ct_bsw', on, 0, 12); }
    setT('pw1', s.ctrl_on, 'dc'); setT('pw2', s.ctrl_on, 'dc'); setT('bt0', s.ctrl_on, 'dc');
    setT('ac0', bus, 'acl'); setT('ac1', bus, 'acn'); setT('ac20', bus, 'acl');
    lk.forEach((k, i) => {
      const on = R[i], I = s.relay_I[i + 1] || 0;
      setT('ac' + (3 + 2 * i), on, I > 5 ? 'hot' : 'ry');
      let st = on ? (I ? `${I.toFixed(2)} A` : 'ON') : '', cls = on ? 'ok' : '';
      if ((k === 'fan1' && fi.fan1_fail || k === 'fan2' && fi.fan2_fail) && on) { st = 'FAILED'; cls = 'bad'; }
      if ((k === 'sv6' && fi.sv6_stuck || k === 'sv8' && fi.sv8_stuck) && on) { st = 'STUCK'; cls = 'bad'; }
      if (k === 'k1coil' && on && !s.cp[0].k) { st = 'coil, K1 open'; cls = 'bad'; }
      if (k === 'k2coil' && on && !s.cp[1].k) { st = 'coil, K2 open'; cls = 'bad'; }
      setBox(k, cls, st);
    });
    setT('ac19', R[8], 'ry');
    const agI = Object.entries(s.I).filter(([k]) => k.includes('Agitator')).reduce((a, [, v]) => a + v, 0);
    setBox('agit', fi.agitator_fail && (R[8] || u.agt_switch) ? 'bad' : s.agit_on ? 'ok' : '', fi.agitator_fail && (R[8] || u.agt_switch) ? 'FAILED' : s.agit_on ? `${agI.toFixed(1)} A` : '');
    setBox('agtsw', u.agt_switch ? 'wr' : '', u.agt_switch ? 'manual ON' : 'off');
    svg.querySelectorAll('.cmp').forEach(g => g.classList.toggle('sel', g.dataset.k === selected));
  }
  const api = { build, update, wires: W };
  if (typeof module !== 'undefined') module.exports = api; else G.Wiring = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
