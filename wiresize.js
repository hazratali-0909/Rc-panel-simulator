/* wiresize.js - recommended wire size per circuit, shown when the cursor is on a wire (or a wire is tapped).
   Basis: copper, PVC 70 °C single-core flexible panel wire (IS 694), ambient up to 40 °C, runs under 10 m,
   bundled in trunking. Power wires are sized to the breaker that protects them (not only to the running current),
   so a short circuit trips the breaker before the wire overheats. Signal wires are sized for strength, not current. */
(function (G) {
  'use strict';
  const NOTE = 'Cu PVC flexible, ≤40 °C, run <10 m. Re-check when the load datasheets arrive.';
  const C = {
    // [size, what it carries, why]
    mains3: ['4 sq mm', 'Incoming 3-phase mains, R Y B N (inverter input + charger)', 'Required 15 kVA inverter: input up to 25 A per phase (load + charger). 4 sq mm ≈ 32 A in trunking, upstream breaker 32 A. Use 6 sq mm if that breaker is 40 A'],
    mains1: ['6 sq mm', 'Incoming mains to Q1 40 A and inverter input', 'Q1 is BB20400C 40 A C curve and the inverter input is rated 41.3 A (load + charger). 6 sq mm ≈ 41 A in trunking (BB20400C terminal takes up to 25 mm² flexible). Upstream supply/cable must also be ≥ 40 A'],
    inv1: ['4 sq mm', 'Inverter output to Q2 25 A and the L / N bus', 'Protected by MCB 25 A. 4 sq mm ≈ 32 A in trunking; 2.5 sq mm (≈24 A) is too small for a 25 A MCB'],
    inv3: ['4 sq mm', 'Inverter output to MCB 25 A and the load bus', 'Required 15 kVA inverter: up to 21.7 A per phase; the wire is protected by MCB 25 A 4P. 4 sq mm ≈ 32 A in trunking; 2.5 sq mm (≈24 A) is too small for a 25 A MCB'],
    comp3: ['2.5 sq mm', 'Bus → K1/K2 → compressor ZB21KQE-TFD (per phase)', 'Running 4.9 A, max operating 7.15 A, LRA 40 A for under 1 s; Copeland sizing current 6.6 A (MCC/1.56). Short-circuit protection is the 25 A MCB, so 2.5 sq mm is the minimum; voltage drop at start < 3 % for 10 m'],
    comp1: ['2.5 sq mm', 'L / N bus → K1 → compressor ZB15KQE-PFJ (R, C)', 'Running ≈ 8 A, max operating 12.8 A, LRA 58 A (nameplate); Copeland MCC 18.5 A → sizing 11.9 A. Protected by Q2 25 A, so 2.5 sq mm is the minimum'],
    cap: ['1.5 sq mm', 'Run capacitor 40 µF 440 V to compressor R / S', 'Capacitor current ≈ 3-4 A (40 µF at about 300 V across it)'],
    ctrlAC: ['1.5 sq mm', 'Bus → controller AC IN / CO Out / N (feeds all relay loads)', 'Relay loads total ≈ 3-4 A (fans, valves, coils, agitator). Use 1.5 sq mm only with a 6 A fuse / MCB in this line (W2); without it use 2.5 sq mm to match the 25 A MCB'],
    ctrlN: ['1.5 sq mm', 'Neutral from MCB 25A N to the controller N / N eu terminals', 'Only the controller side uses N here: the 3-phase compressors take no neutral. Carries the relay loads + converter return, ≈ 3-4 A (fans, SV coils, K1/K2 coils, agitator). Same size as the controller L (AC IN) wire, which has the 6 A fuse'],
    hlkAC: ['1.0 sq mm', 'AC-DC converter input 230 V AC', 'HLK-40M12 input up to 1 A (label). Fuse 1-2 A slow at the tap'],
    dc12b: ['1.0 sq mm', 'AC-DC converter 12 V DC output → controller V+ / GND', 'HLK-40M12: up to 3.3 A. 1.0 sq mm keeps the 12 V drop under 0.1 V for 1 m'],
    dc12: ['1.0 sq mm', 'AC-DC converter 12 V DC output → controller V+ / GND', 'HLK-40M12: up to 3.3 A. 1.0 sq mm keeps the 12 V drop under 0.1 V for 1 m'],
    vprd: ['1.0 sq mm', 'Phase protection relay supply / sensing', 'Takes a few mA. 1.0 sq mm for strength; fuse 2 A at the tap (the bus breaker is much larger)'],
    k0coil: ['1.0 sq mm', 'K0 contactor coil circuit (via VPRD2M contact)', 'Coil ≈ 0.05-0.3 A (pull-in). Fuse 2 A at the tap'],
    coil: ['1.0 sq mm', 'Board relay → contactor coil', 'Coil ≈ 0.05 A holding, ≈ 0.3 A pull-in'],
    fan: ['1.0 sq mm', 'Board relay → condenser / evaporator fan', 'Fan 0.82 A running (HICOOL 4E-400S)'],
    sv: ['1.0 sq mm', 'Board relay → solenoid valve coil', 'Coil 12 W ≈ 0.1 A (Danfoss BF230AS)'],
    agit: ['1.5 sq mm', 'CO / AGT switch → agitator motor', 'Agitator ≈ 1.6 A running, ≈ 5 A start (assumed until datasheet)'],
    chg: ['1.0 sq mm', 'Relay 9 → charging relay coil', 'Small coil current'],
    di: ['0.75 sq mm', 'Digital input loop (DI pin → dry contact → GND)', 'About 9.5 mA at 12 V. 0.75 sq mm for strength; keep away from 230 V wires. Over 15 m: twisted pair'],
    temp: ['0.5 sq mm', 'Temperature sensor (thermistor) 2-wire', 'Micro-amp current. Shielded twisted pair, shield to GND at the controller end only, away from motor and contactor wires'],
    ma420: ['0.75 sq mm', '4-20 mA pressure sensor loop (V+ → sensor → A input → GND)', 'Max 20 mA. Shielded twisted pair, shield to GND at the controller end only'],
    sense: ['0.75 sq mm', 'Battery voltage sense', 'Under 1 mA. Put a 0.5 A fuse close to the battery + terminal (the wire is fed straight from the battery)'],
    jumper: ['0.75 sq mm', 'Terminal jumper (12V ↔ V+, GND)', 'Sense current only'],
  };
  const BMC = id => {
    if (/^m[RYBN]$/.test(id) || /^k0[RYB]$/.test(id) || /^inv[RYB]$/.test(id)) return C.mains3;
    if (id === 'bN') return C.ctrlN;
    if (/^io[RYBN]$/.test(id) || /^b[RYB]$/.test(id)) return C.inv3;
    if (/^[km][12][RYB]$/.test(id)) return C.comp3;
    if (/^k[12]A[12]$/.test(id) || /^k[12]coil[rn]$/.test(id)) return C.coil;
    if (/^vp[RYBN]$/.test(id)) return C.vprd;
    if (['k0feed', 'k0a1', 'k0a2'].includes(id)) return C.k0coil;
    if (['acL', 'coOut', 'acin', 'acn'].includes(id)) return C.ctrlAC;
    if (['hlkL', 'hlkN'].includes(id)) return C.hlkAC;
    if (['hlk12', 'hlkg'].includes(id)) return C.dc12b;
    if (['v12', 'g12'].includes(id)) return C.jumper;
    if (/^fan[12][rn]$/.test(id)) return C.fan;
    if (/^sv\d[rn]$/.test(id)) return C.sv;
    if (['agn', 'agr', 'agtA', 'agtB'].includes(id)) return C.agit;
    if (/^(di\d|dig|di2g|ps\d[ab])$/.test(id)) return C.di;
    if (/^t\d[gs]$/.test(id)) return C.temp;
    if (['p1s', 'p1v', 'vplus', 'agnd'].includes(id)) return C.ma420;
    return null;
  };
  const REFER = id => {
    if (['mainsL', 'mainsN', 'q1L', 'q1N'].includes(id)) return C.mains1;
    if (['invL', 'invN', 'busL', 'busN'].includes(id)) return C.inv1;
    if (['k1L1', 'k1L2', 'k1T1', 'k1T2'].includes(id)) return C.comp1;
    if (['capR', 'capS'].includes(id)) return C.cap;
    if (['k1A1', 'k1A2', 'k1coilr', 'k1coiln'].includes(id)) return C.coil;
    if (['k0a1', 'k0a2'].includes(id)) return C.k0coil;
    if (['vprdL', 'vprdN'].includes(id)) return C.vprd;
    if (['acin', 'acn'].includes(id)) return C.ctrlAC;
    if (['hlkL', 'hlkN'].includes(id)) return [C.ctrlAC[0], 'Bus → AC-DC converter and controller AC IN / N', C.ctrlAC[2]];
    if (['hlk12', 'hlkg'].includes(id)) return C.dc12;
    if (/^(cond|evap)[rn]$/.test(id)) return C.fan;
    if (/^sv\d[rn]$/.test(id)) return C.sv;
    if (/^chg[rn]$/.test(id)) return C.chg;
    if (/^(di\d|di\dg|ps1[ab]|dr[ab])$/.test(id)) return C.di;
    if (/^t\d[gs]$/.test(id)) return C.temp;
    if (['p1s', 'p2s', 'p1v', 'p2v', 'vplus', 'agnd'].includes(id)) return C.ma420;
    if (['car12', 'carg', 'li72', 'lig'].includes(id)) return C.sense;
    return null;
  };
  let tip = null;
  function show(e, d) {
    if (!tip) {
      tip = document.createElement('div');
      tip.style.cssText = 'position:fixed;z-index:60;max-width:330px;background:#111827;color:#fff;border-radius:8px;padding:8px 10px;font:12.5px/1.4 system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.3);pointer-events:none;display:none';
      document.body.appendChild(tip);
    }
    tip.innerHTML = `<div style="font-size:17px;font-weight:700">${d[0]}</div><div style="margin:2px 0 4px">${d[1]}</div><div style="color:#cbd5e1">${d[2]}</div><div style="color:#94a3b8;margin-top:4px;font-size:11px">${NOTE}</div>`;
    tip.style.display = 'block';
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8), y = e.clientY + 16 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 10 : e.clientY + 16;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  const hide = () => { if (tip) tip.style.display = 'none'; };
  // adds a wide invisible hit line on every sized wire; panel = 'bmc' | 'refer'
  function attach(svgEl, wires, panel) {
    const look = panel === 'bmc' ? BMC : REFER, ns = 'http://www.w3.org/2000/svg';
    wires.forEach(w => {
      const d = look(w.id); if (!d) return;
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', w.d); p.setAttribute('class', 'whit'); p.dataset.w = w.id;
      const t = document.createElementNS(ns, 'title'); t.textContent = `${d[0]} · ${d[1]}`; p.appendChild(t);
      p.addEventListener('mousemove', e => { t.textContent = ''; show(e, d); svgEl.querySelector('#w_' + w.id)?.classList.add('hov'); });
      p.addEventListener('mouseleave', () => { hide(); svgEl.querySelector('#w_' + w.id)?.classList.remove('hov'); });
      p.addEventListener('click', e => { e.stopPropagation(); show(e, d); });
      const first = svgEl.querySelector('.cmp'); first ? svgEl.insertBefore(p, first) : svgEl.appendChild(p);
    });
    svgEl.addEventListener('mouseleave', hide);
  }
  const api = { attach, BMC, REFER, C };
  if (typeof module !== 'undefined') module.exports = api; else G.WireSize = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
