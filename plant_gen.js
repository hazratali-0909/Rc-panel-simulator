/* plant_gen.js - generic panel model for the Panel builder. Same board (RC_Main_Board_V3 + RC_UI_Board_V2),
   any wiring: the panel is described by a config made on the "Add new panel" page (relays -> loads, DI -> switches,
   T1-T5 / A0-A2 -> sensor places, supply, inverter, battery). The real firmware runs unchanged; the physics here is
   generic (one cooled space, R404A-like pressures), so firmware logic is exact and temperatures are approximate. */
(function (G) {
  'use strict';
  const FwEmu = (typeof module !== 'undefined') ? require('./fwemu.js') : G.FwEmu;
  const UiMod = (typeof module !== 'undefined') ? require('./uiemu.js') : G.UiEmuMod;
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;

  /* ---------- what can be connected (used by the builder page too) ---------- */
  const LOADS = {
    none: { t: 'Not used', A: 0 },
    compressor: { t: 'Compressor (via contactor)', A: 0, kw: 1.65 },
    fan_cond: { t: 'Condenser fan', A: 0.8 },
    fan_evap: { t: 'Evaporator fan', A: 0.5 },
    sv: { t: 'Solenoid valve', A: 0.1 },
    heater: { t: 'Heater / defrost', A: 0, kw: 1.0 },
    agitator: { t: 'Agitator / stirrer', A: 1.5 },
    pump: { t: 'Pump', A: 1.0 },
    coil: { t: 'Other contactor / relay coil', A: 0.1 },
    charger: { t: 'Battery charger relay', A: 0.2 },
    light: { t: 'Light', A: 0.2 },
    alarm: { t: 'Alarm / buzzer', A: 0.05 },
  };
  const DIS = {
    none: { t: 'Not used' },
    mains: { t: 'Mains present (K0 contact)' },
    vprd: { t: 'Voltage OK (VPRD / phase relay)' },
    hp: { t: 'High-pressure switch' },
    lp: { t: 'Low-pressure switch' },
    oload: { t: 'Compressor overload contact' },
    door: { t: 'Door switch (closed = door shut)' },
    mcb: { t: 'MCB / protection aux contact' },
    flow: { t: 'Flow switch (pump running)' },
    level: { t: 'Level / float switch' },
    manual: { t: 'Manual switch / button' },
  };
  const TEMPS = {
    none: { t: 'Not fitted' },
    space: { t: 'Cooled space (room / box / tank)' },
    product: { t: 'Product (milk, water, goods)' },
    evap: { t: 'Evaporator coil' },
    cond: { t: 'Condenser coil' },
    discharge: { t: 'Compressor discharge' },
    suction: { t: 'Suction line' },
    ambient: { t: 'Ambient / outside' },
  };
  const PRESS = { none: { t: 'Not fitted' }, high: { t: 'High side (discharge)' }, low: { t: 'Low side (suction)' } };
  const NAME_SETS = {
    refer: { scen: { 0: 'Standby', 1: 'Charging', 2: 'Thermal cooling', 3: 'D_Cooling', 4: 'Defrost', 255: 'Stopped (issue)' }, issue: { 0: 'None', 1: 'Pressure (DI4)', 2: 'Voltage (DI3)', 3: 'High temperature', 4: 'Low battery', 5: 'T1 sensor', 6: 'T2 sensor', 7: 'T3 sensor', 8: 'T4 sensor', 9: 'T5 sensor' } },
    bmc: { scen: { 0: 'Standby', 1: 'Charging', 2: 'Cooling', 3: 'D_Cooling', 4: 'Defrost', 255: 'Stopped (issue)' }, issue: { 0: 'None', 1: 'PS1 open (DI4)', 2: 'PS2 open (DI5)', 3: 'High discharge temp', 4: 'Low battery', 5: 'Phase fault (DI3)', 6: 'T1 sensor', 7: 'T2 sensor', 8: 'T3 sensor', 9: 'T4 sensor', 10: 'T5 sensor' } },
    none: { scen: {}, issue: { 0: 'None' } },
  };
  /* R404A-like saturation pressure (bar gauge) vs temperature */
  const PT = [[-40, 0.3], [-30, 1.0], [-20, 2.0], [-10, 3.4], [0, 5.1], [10, 7.3], [20, 10.0], [30, 13.3], [40, 17.2], [50, 22.0], [60, 27.5], [70, 34]];
  const psat = T => { if (T <= PT[0][0]) return PT[0][1]; for (let i = 1; i < PT.length; i++) if (T <= PT[i][0]) { const [a, pa] = PT[i - 1], [b, pb] = PT[i]; return pa + (pb - pa) * (T - a) / (b - a); } return PT[PT.length - 1][1]; };
  const relax = (x, target, tau, dt) => x + (target - x) * (1 - Math.exp(-dt / Math.max(tau, 1e-3)));

  /* normalise a builder config (fills defaults) */
  function norm(cfg) {
    const c = JSON.parse(JSON.stringify(cfg || {}));
    c.supply = Object.assign({ phases: 1, V: 230, inverter: false, inv_kVA: 7, inv_surge: 2, battery: false, battery_V: 72, battery_sense: false, batt_R: 0.05, car12: 12.6, Ta: 32, space: 'medium', hp_cut: 26, lp_cut: 0.5 }, c.supply || {});
    c.relays = c.relays || {}; c.di = c.di || {}; c.temps = c.temps || {}; c.press = c.press || {};
    for (let i = 1; i <= 9; i++) { const r = Object.assign({ type: 'none', name: '' }, c.relays[i] || {}); if (!LOADS[r.type]) r.type = 'none'; const L = LOADS[r.type];
      if (r.type === 'compressor') { r.kw = +r.kw || L.kw; r.ph = +r.ph || c.supply.phases; r.comp = +r.comp || 1; }
      if (r.type === 'heater') r.kw = +r.kw || L.kw;
      if (r.A === undefined || r.A === '' || isNaN(+r.A)) r.A = L.A; r.A = +r.A;
      if (!r.name) r.name = r.type === 'compressor' ? 'Compressor ' + r.comp : r.type === 'none' ? 'spare' : L.t;
      c.relays[i] = r; }
    for (let i = 1; i <= 10; i++) { const d = Object.assign({ type: 'none', name: '', invert: false }, c.di[i] || {}); if (!DIS[d.type]) d.type = 'none'; d.comp = +d.comp || 1; if (!d.name) d.name = d.type === 'none' ? 'free' : DIS[d.type].t; c.di[i] = d; }
    for (let i = 1; i <= 5; i++) { const s = Object.assign({ loc: 'none', name: '' }, c.temps[i] || {}); if (!TEMPS[s.loc]) s.loc = 'none'; s.comp = +s.comp || 1; if (!s.name) s.name = TEMPS[s.loc].t; c.temps[i] = s; }
    for (let i = 1; i <= 3; i++) { const p = Object.assign({ loc: 'none', name: '' }, c.press[i] || {}); if (!PRESS[p.loc]) p.loc = 'none'; p.comp = +p.comp || 1; if (!p.name) p.name = PRESS[p.loc].t; c.press[i] = p; }
    c.names = c.names || 'refer';
    return c;
  }
  const compRelays = c => Object.entries(c.relays).filter(([, r]) => r.type === 'compressor').map(([i, r]) => ({ idx: +i - 1, n: r.comp }));
  const nComp = c => Math.max(0, ...Object.values(c.relays).filter(r => r.type === 'compressor').map(r => r.comp));

  function build(cfgIn) {
    const C = norm(cfgIn);
    const NS = NAME_SETS[C.names] || NAME_SETS.refer;
    const SCEN = Object.assign({}, NS.scen, C.scen_names || {}), ISSUE = Object.assign({}, NS.issue, C.issue_names || {});
    const RELAY_LOAD = {}; for (let i = 1; i <= 9; i++) RELAY_LOAD[i] = C.relays[i].type === 'none' ? 'not used' : C.relays[i].name;
    const DI_NAME = {}; for (let i = 1; i <= 10; i++) DI_NAME[i] = `DI${i} ${C.di[i].name}`;
    const T_NAME = {}; for (let i = 1; i <= 5; i++) T_NAME[i] = `T${i} ${C.temps[i].loc === 'none' ? '(not fitted)' : C.temps[i].name}`;
    const P_NAME = {}; for (let i = 1; i <= 3; i++) P_NAME[i] = `A/${i - 1} ${C.press[i].loc === 'none' ? '(not fitted)' : C.press[i].name}`;
    const FAULT_INJ = {};
    for (let i = 1; i <= 9; i++) { const r = C.relays[i]; if (r.type === 'none') continue; FAULT_INJ['load' + i] = `${r.name} (R${i}) failed`; if (r.type === 'compressor') FAULT_INJ['lock' + i] = `${r.name} locked rotor`; }
    if (C.supply.phases === 3) FAULT_INJ.phase_loss = 'Mains phase L3 lost';
    if (C.supply.inverter) FAULT_INJ.inverter_fail = 'Inverter failed';
    FAULT_INJ.hlk_fail = '12 V AC-DC converter failed';
    if (nComp(C)) FAULT_INJ.low_gas = 'Refrigerant leak (low gas)';
    FAULT_INJ.rs485_fail = 'RS485 link UI ↔ main board broken';
    for (let i = 1; i <= 3; i++) if (C.press[i].loc !== 'none') FAULT_INJ['pwire' + i] = `Pressure sensor A/${i - 1} wire broken`;
    FAULT_INJ.mode_switch_float = 'UI mode switch floating';
    const CR = compRelays(C);

    class Sim {
      constructor(image, comp, seed, uiImage) { this.image = image; this.comp = comp; this.seed = seed || 12345; this.uiImage = uiImage || null; this.cfg = C; this.reset(); }
      rand() { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed / 0x7fffffff; }
      reset() {
        const s = C.supply;
        this.t = 0;
        this.ui = { board_sw: 1, ph_on: [1, 1, 1], mains_on: true, mains_V: s.V, mode_switch: 1, power: 1, physics: true, ui_on_at_boot: 1, emulate_ui: !!this.uiImage, door_open: false, car_V: s.car12, li_V_ocv: s.battery ? s.battery_V + 6 : 0, Ta: s.Ta };
        this.uiEmu = null; this.btnUntil = [0, 0, 0, 0, 0, 0];
        this.force_di = {}; for (let i = 1; i <= 10; i++) this.force_di[i] = null;
        this.man = {}; for (let i = 1; i <= 10; i++) this.man[i] = true;        // user switches (door, level, manual): closed
        this.force_t = { 1: null, 2: null, 3: null, 4: null, 5: null };
        this.force_p = { 1: null, 2: null, 3: null };
        this.finj = {}; for (const k in FAULT_INJ) this.finj[k] = false;
        const Ta = s.Ta;
        this.th = { space: 30, product: 30, evap: 30, cond: Ta, disc: {}, suct: {} };
        this.cp = {}; for (let n = 1; n <= Math.max(1, nComp(C)); n++) { this.cp[n] = { run: false, start_t: null, stop_t: -1e9, ol_until: 0, locked: 0, hp_open: false, lp_open: false, ph: psat(Ta), pl: psat(Ta), starts: [] }; this.th.disc[n] = Ta; this.th.suct[n] = Ta; }
        this.ctrl_on = false; this.emu = null; this.VL = 0; this.Vph = [0, 0, 0]; this.I = {}; this.Iph = [0, 0, 0]; this.relays = Array(9).fill(false); this.prev = Array(9).fill(false);
        this.toggles = Array.from({ length: 9 }, () => []); this.issue_changes = []; this.last_issue = 0; this.last_scen = 0;
        this.fw = { issue: 0, scen: 0, curr: 0, pwr: 0, compwait: 0, sw: 1 }; this.events = []; this.faults = {}; this.hist = [];
        this.next_float = 0; this.boots = 0; this.src = 'none'; this.li_V = 0; this.I_batt = 0;
        this.di = {}; this.temps = {}; for (let i = 1; i <= 10; i++) this.di[i] = false; for (let i = 1; i <= 5; i++) this.temps[i] = C.temps[i].loc === 'none' ? -999 : 30; this.press = { 1: null, 2: null, 3: null }; this.evn = 0;
        this.inv_trip_until = 0; this.inv_over_t = 0; this.vprd_ok = false; this.vprd_t = 0; this.compStarts = 0;
        this.k1 = false; this.comp_run = false; this.comp_starts = [];
        this.ev(`Simulation reset (${C.name || 'custom panel'})`);
      }
      ev(text, kind = 'info') { if (/^Compressor (\d )?start/.test(text)) this.compStarts++; this.events.push({ t: +this.t.toFixed(1), kind, text }); if (this.events.length > 500) this.events.shift(); }
      fault(id, active, sev, title, detail, fix = '') {
        const f = this.faults[id];
        if (active) {
          if (!f || !f.active) { this.faults[id] = { id, sev, title, detail, fix, active: true, first: f ? f.first : +this.t.toFixed(1), last: +this.t.toFixed(1), count: f ? f.count + 1 : 1 }; this.ev(`${sev}: ${title} - ${detail}`, sev.toLowerCase()); }
          else { f.detail = detail; f.last = +this.t.toFixed(1); }
        } else if (f && f.active) f.active = false;
      }
      remote() { return 'not available for a custom panel'; }
      resetBreakers() { this.inv_trip_until = 0; for (const n in this.cp) this.cp[n].ol_until = 0; this.ev('Protections reset by hand'); }
      ctrlPower(on) {
        if (on && !this.ctrl_on) {
          this.emu = new FwEmu.FirmwareEmu(this.image); this.emu_t0 = this.t; this.ctrl_on = true; this.boots++; this.ui_boot_pending = true; this.evn = 0;
          this.ev('Controller powered: firmware boots' + (this.boots > 1 ? ' (again)' : ''));
          if (this.ui.emulate_ui && this.uiImage) { this.uiEmu = new (UiMod || G.UiEmuMod).UiEmu(this.uiImage); this.uiEmu.mainEmu = this.emu; this.ui_boot_pending = false; this.ev('UI board firmware boots (own CPU, Modbus master)'); }
        } else if (!on && this.ctrl_on) { this.ctrl_on = false; this.emu = null; this.uiEmu = null; this.ev(this.ui.board_sw === 0 ? 'Main board switch SW1 OFF: relays off' : 'Controller lost 12 V supply: firmware stopped, all relays off', 'warn'); }
      }
      press_(n, side) { const c = this.cp[n] || this.cp[1]; return side === 'high' ? c.ph : c.pl; }
      step(dt) {
        const ui = this.ui, fi = this.finj, S = C.supply; this.t += dt; const t = this.t;
        /* ---- supply */
        const Vm = ui.mains_on ? ui.mains_V : 0, po = ui.ph_on || [1, 1, 1];
        const ph = S.phases === 3 ? [po[0] ? Vm : 0, po[1] ? Vm : 0, fi.phase_loss || !po[2] ? 0 : Vm] : [Vm, 0, 0];
        this.mainsPh = ph;
        const mainsOk = S.phases === 3 ? Math.min(...ph) > 90 : ph[0] > 90;
        const invOk = S.inverter && !fi.inverter_fail && t >= this.inv_trip_until;
        let src = 'none', Vbus = 0;
        if (mainsOk) { src = 'mains'; Vbus = S.phases === 3 ? Math.min(...ph) : ph[0]; }
        else if (invOk) { src = 'inverter (battery)'; Vbus = 230; }
        else if (S.phases === 3 && Math.max(...ph) > 90) { src = 'mains (phase missing)'; Vbus = Math.max(...ph); }
        this.src = src; this.VL = Vbus; this.Vph = src.startsWith('inverter') ? [230, S.phases === 3 ? 230 : 0, S.phases === 3 ? 230 : 0] : ph;
        const healthy = src.startsWith('inverter') ? true : (S.phases === 3 ? ph.every(v => v >= 190 && v <= 260) : ph[0] >= 190 && ph[0] <= 260);
        if (healthy !== this.vprd_ok) { this.vprd_t += dt; if (this.vprd_t >= (healthy ? 5 : 2)) { this.vprd_ok = healthy; this.vprd_t = 0; this.ev(`Voltage relay ${healthy ? 'OK: contact closed' : 'TRIPPED: contact open'}`, healthy ? 'info' : 'warn'); } } else this.vprd_t = 0;
        this.conv_ok = !fi.hlk_fail && Vbus >= 85;
        this.ctrlPower(this.conv_ok && ui.board_sw !== 0);
        /* ---- battery (72 V terminal) */
        const Pbus = Object.values(this.I).reduce((a, b) => a + b, 0) * Vbus;
        if (S.battery) { this.I_batt = src.startsWith('inverter') ? Pbus / 0.9 / Math.max(ui.li_V_ocv, 1) : 0; this.li_V = Math.max(0, ui.li_V_ocv - this.I_batt * S.batt_R); } else this.li_V = 0;
        if (ui.physics) this.thermal(dt);
        /* ---- digital inputs */
        const di = {};
        for (let i = 1; i <= 10; i++) {
          const d = C.di[i], cp = this.cp[d.comp] || this.cp[1]; let v = false;
          switch (d.type) {
            case 'mains': v = mainsOk; break;
            case 'vprd': v = this.vprd_ok && Vbus > 90; break;
            case 'hp': v = !cp.hp_open; break;
            case 'lp': v = !cp.lp_open; break;
            case 'oload': v = t >= cp.ol_until; break;
            case 'door': v = !ui.door_open; break;
            case 'mcb': v = true; break;
            case 'flow': v = Object.entries(C.relays).some(([k, r]) => r.type === 'pump' && this.relays[+k - 1] && !fi['load' + k]); break;
            case 'level': case 'manual': v = this.man[i]; break;
          }
          if (d.invert) v = !v;
          if (this.force_di[i] !== null) v = !!this.force_di[i];
          di[i] = v;
        }
        /* ---- analog */
        const temps = {};
        for (let i = 1; i <= 5; i++) {
          const s = C.temps[i]; let v;
          switch (s.loc) { case 'space': v = this.th.space; break; case 'product': v = this.th.product; break; case 'evap': v = this.th.evap; break; case 'cond': v = this.th.cond; break;
            case 'discharge': v = this.th.disc[s.comp] ?? S.Ta; break; case 'suction': v = this.th.suct[s.comp] ?? S.Ta; break; case 'ambient': v = ui.Ta; break; default: v = -999; }
          temps[i] = this.force_t[i] !== null ? this.force_t[i] : (v <= -900 ? -999 : Math.round(v * 10) / 10);
        }
        const press = {};
        for (let i = 1; i <= 3; i++) { const p = C.press[i]; press[i] = p.loc === 'none' || fi['pwire' + i] ? null : +this.press_(p.comp, p.loc).toFixed(2); if (this.force_p[i] !== null) press[i] = this.force_p[i]; }
        this.di = di; this.temps = temps; this.press = press;
        /* ---- firmware */
        let relays;
        if (this.ctrl_on) {
          const e = this.emu, I = e.inputs;
          for (let i = 1; i <= 10; i++) I.di[i] = di[i];
          for (let i = 1; i <= 5; i++) I.temp[i] = +temps[i];
          for (let i = 1; i <= 3; i++) { if (press[i] === null) { I.pressure[i] = 0; I.pstat[i] = 1; } else { I.pressure[i] = +press[i]; I.pstat[i] = 0; } }
          I.dc[1] = ui.car_V; I.dc[2] = S.battery_sense ? this.li_V : 0; I.adcPin = null;
          if (this.fx && this.fx.cfg.hyst && S.battery_sense) { const lim = e.vmap['sys.DCVal2'] ? e.readVar(e.vmap['sys.DCVal2']) : 68; I.dc[2] = Fix.v72(this, t, this.li_V, lim); }
          if (this.ui_boot_pending && t - this.emu_t0 > 1.5) { this.ui_boot_pending = false; ui.power = ui.ui_on_at_boot ? 1 : 0; this.ev('UI board boots: power ' + (ui.power ? 'ON' : 'OFF')); }
          let sw = ui.mode_switch;
          if (fi.mode_switch_float) { if (t >= this.next_float) { this.next_float = t + 1 + this.rand() * 24; this.fval = this.rand() < 0.5 ? 0 : 1; } sw = this.fval ?? sw; }
          const ms = Math.round((t - this.emu_t0) * 1000);
          if (this.uiEmu) {
            const u = this.uiEmu; u.mainEmu = fi.rs485_fail ? null : e;
            for (let b = 1; b <= 5; b++) u.buttons[b] = t < this.btnUntil[b] ? 1 : 0;
            u.buttons[6] = sw; e.runUntil(ms); u.runUntil(ms);
            const pw = u.u8('current_power_state'); if (pw !== null) ui.power = pw;
          } else { if (t - this.emu_t0 > 1 && !fi.rs485_fail) { e.modbus(0, ui.power); e.modbus(22, sw); } e.runUntil(ms); }
          const a = e.sysAddr(), rd = (n, w) => { const v = e.vmap['sys.' + n]; return v ? e.readVar(v) : 0; };
          this.fw = { issue: rd('Issue'), scen: rd('Scenario'), curr: rd('CurrScenario'), compwait: rd('CompWait') || Math.max(rd('CompWait1'), rd('CompWait2')), pwr: e.syms.current_power_state !== undefined ? e.rd8(e.syms.current_power_state) : ui.power, sw, debug: !!e.vmap['sys.Issue'] };
          relays = e.relays.slice(); if (this.fx) relays = Fix.relays(this, relays, t, CR.map(x => x.idx));
          for (; this.evn < e.evlog.length; this.evn++) this.ev('Firmware log: ' + e.evlog[this.evn][1]);
        } else { relays = Array(9).fill(false); if (this.fx) Fix.relays(this, relays, t, CR.map(x => x.idx)); this.fw = { issue: 0, scen: 0, curr: 0, compwait: 0, pwr: 0, sw: ui.mode_switch }; }
        this.relays = relays;
        for (let i = 0; i < 9; i++) {
          if (relays[i] !== this.prev[i]) { this.toggles[i].push(t); this.ev(`R${i + 1} ${relays[i] ? 'ON ' : 'OFF'} (${RELAY_LOAD[i + 1]})`); }
          while (this.toggles[i].length && t - this.toggles[i][0] > 60) this.toggles[i].shift();
        }
        this.loads(dt);
        this.prev = relays.slice();
        /* ---- inverter load */
        if (src.startsWith('inverter')) {
          const VA = this.Iph.reduce((a, b) => a + b, 0) * 230, rated = S.inv_kVA * 1000;
          if (VA > rated * S.inv_surge) this.invTrip(`surge ${VA.toFixed(0)} VA > ${(rated * S.inv_surge).toFixed(0)} VA`);
          else if (VA > rated) { this.inv_over_t += dt; if (this.inv_over_t > 5) this.invTrip(`overload ${VA.toFixed(0)} VA > ${rated} VA for 5 s`); }
          else this.inv_over_t = 0;
        }
        this.k1 = CR.length ? relays[CR[0].idx] : false; this.comp_run = Object.values(this.cp).some(c => c.run);
        this.comp_starts = [].concat(...Object.values(this.cp).map(c => c.starts));
        this.rules(dt);
        if (!this.hist.length || t - this.hist[this.hist.length - 1].t >= 1) {
          let R = 0; for (let i = 0; i < 9; i++) if (relays[i]) R |= 1 << i;
          this.hist.push({ t: +t.toFixed(1), T1: temps[1], T2: temps[2], T3: temps[3], T4: temps[4], T5: temps[5], P1: press[1], P2: press[2], VL: +Vbus.toFixed(1), I: +this.Iph[0].toFixed(2), li: +this.li_V.toFixed(1), scen: this.fw.scen, issue: this.fw.issue, R });
          if (this.hist.length > 7200) this.hist.shift();
        }
        if (this.fw.issue !== this.last_issue) { this.ev(`Firmware issue → ${this.fw.issue} (${ISSUE[this.fw.issue] || '?'})`, this.fw.issue ? 'warn' : 'info'); this.issue_changes.push(t); this.last_issue = this.fw.issue; }
        while (this.issue_changes.length && t - this.issue_changes[0] > 600) this.issue_changes.shift();
        if (this.fw.scen !== this.last_scen) { this.ev(`Firmware scenario → ${SCEN[this.fw.scen] ?? this.fw.scen}`); this.last_scen = this.fw.scen; }
      }
      activeFaults() { const SEV = { FAIL: 0, WARN: 1, INFO: 2 }; return Object.values(this.faults).sort((a, b) => (b.active - a.active) || ((SEV[a.sev] ?? 3) - (SEV[b.sev] ?? 3))); }
      pressButton(b, ms = 300) { this.btnUntil[b] = this.t + ms / 1000; this.ev(`UI button B${b} pressed${ms > 1000 ? ' (hold ' + (ms / 1000).toFixed(1) + ' s)' : ''}`); }
      uiState() { const u = this.uiEmu; if (!u) return null; return { text: u.text(), disp: u.dispOn, leds: u.leds, q: u.queries, qerr: u.qerr, halted: u.halted }; }
      spaceT() { return this.th.space; }
      invTrip(why) { this.inv_trip_until = this.t + 10; this.inv_over_t = 0; this.ev(`Inverter shut down: ${why}. Restarts in 10 s`, 'fail'); this.fault('inv_trip', true, 'FAIL', 'Inverter overload trip', why, 'Inverter surge rating must cover the compressor start current plus running loads'); }
      /* ---- loads: currents and compressor states */
      loads(dt) {
        const t = this.t, fi = this.finj, S = C.supply, V = this.VL, live = V > 150;
        const I = {}, Iph = [0, 0, 0];
        for (let i = 1; i <= 9; i++) {
          const r = C.relays[i], on = this.relays[i - 1] && live && !fi['load' + i];
          let a = 0;
          if (r.type === 'compressor') {
            const c = this.cp[r.comp]; if (!c) continue;
            const want = on && t >= c.ol_until;
            if (want && !c.run) {
              c.run = true; c.start_t = t; c.starts.push(t); while (c.starts.length && t - c.starts[0] > 3600) c.starts.shift();
              const dp = c.ph - c.pl, off = t - c.stop_t;
              c.locked = fi['lock' + i] || dp > 6 ? t : 0;
              this.ev(`Compressor ${r.comp} start (${r.name})${off < 1e8 ? `, off ${Math.round(off)} s` : ''}${dp > 6 ? `, pressures not equal (${dp.toFixed(1)} bar): stalls` : ''}`, dp > 6 ? 'warn' : 'info');
            } else if (!want && c.run) { c.run = false; c.stop_t = t; c.locked = 0; this.ev(`Compressor ${r.comp} stop`); }
            if (c.run && c.locked && t - c.locked > 8) { c.run = false; c.stop_t = t; c.locked = 0; c.ol_until = t + 300; this.ev(`Compressor ${r.comp} overload trip (locked rotor), resets in 300 s`, 'fail'); this.fault('ol' + r.comp, true, 'FAIL', `Compressor ${r.comp} overload trip`, 'started against high pressure or locked rotor', 'Minimum off-time before restart; check pressure equalisation'); }
            if (c.run) {
              const rla = r.ph === 3 ? r.kw * 1000 / (1.732 * 400 * 0.85) : r.kw * 1000 / (230 * 0.85);
              a = (t - c.start_t < 0.6 || c.locked) ? rla * 5.5 : rla * (this.condBad ? 1.25 : 1);
              if (r.ph === 3) { Iph[0] += a; Iph[1] += a; Iph[2] += a; } else Iph[0] += a;
            }
          } else if (on) {
            a = r.type === 'heater' ? r.kw * 1000 / 230 : r.A; Iph[0] += a;
          }
          if (a) I[`R${i} ${r.name}`] = a;
        }
        this.I = I; this.Iph = Iph;
      }
      /* ---- generic thermal model: one cooled space */
      thermal(dt) {
        const S = C.supply, fi = this.finj, th = this.th, Ta = this.ui.Ta, rel = this.relays;
        const size = { small: 0.5, medium: 1, large: 2.5 }[S.space] || 1;
        const Cs = 400 * size, UA = 0.04 * size;            // kJ/K, kW/K
        const isOn = type => Object.entries(C.relays).filter(([, r]) => r.type === type).map(([k]) => rel[+k - 1] && !fi['load' + k] && this.VL > 150);
        const condFans = isOn('fan_cond'), evapFans = isOn('fan_evap'), heaters = Object.entries(C.relays).filter(([k, r]) => r.type === 'heater' && rel[+k - 1] && !fi['load' + k] && this.VL > 150);
        const condOk = !condFans.length || condFans.some(x => x), evapOk = !evapFans.length || evapFans.some(x => x);
        let Q = 0, anyRun = false;
        for (const [k, r] of Object.entries(C.relays)) {
          if (r.type !== 'compressor') continue; const c = this.cp[r.comp]; if (!c || !c.run || c.locked) continue;
          anyRun = true; Q += r.kw * 1.9 * (evapOk ? 1 : 0.35) * (condOk ? 1 : 0.7) * (fi.low_gas ? 0.3 : 1);
        }
        const Qh = heaters.reduce((a, [, r]) => a + r.kw, 0);
        const door = this.ui.door_open ? 0.08 * size : 0;
        th.space += ((UA + door) * (Ta - th.space) - Q + Qh * 0.5) / Cs * dt;
        th.product = relax(th.product, th.space, 1800 * size, dt);
        th.evap = relax(th.evap, anyRun ? th.space - (evapOk ? 8 : 18) - (fi.low_gas ? 6 : 0) : th.space + Qh * 15, anyRun ? 60 : 180, dt);
        this.condBad = anyRun && !condOk;
        th.cond = relax(th.cond, anyRun ? Ta + (condOk ? 12 : 30) : Ta, anyRun ? (condOk ? 60 : 240) : 300, dt);
        for (const n in this.cp) {
          const c = this.cp[n];
          th.disc[n] = relax(th.disc[n], c.run && !c.locked ? th.cond + 35 + (fi.low_gas ? 25 : 0) : Ta, 150, dt);
          th.suct[n] = relax(th.suct[n], c.run && !c.locked ? th.evap + 6 : Ta, 120, dt);
          const hiT = c.run && !c.locked ? th.cond + 3 : null;
          if (c.run && !c.locked) { c.ph = relax(c.ph, psat(hiT) * (fi.low_gas ? 0.8 : 1), 20, dt); c.pl = relax(c.pl, psat(th.evap) * (fi.low_gas ? 0.4 : 1), 20, dt); }
          else { const eq = psat((th.cond + th.evap) / 2); c.ph = relax(c.ph, eq, 90, dt); c.pl = relax(c.pl, eq, 90, dt); }
          if (!c.hp_open && c.ph > S.hp_cut) { c.hp_open = true; this.ev(`High pressure ${c.ph.toFixed(1)} bar > ${S.hp_cut}: HP switch opens`, 'warn'); }
          else if (c.hp_open && c.ph < S.hp_cut - 6) { c.hp_open = false; this.ev('HP switch closes again'); }
          if (!c.lp_open && c.run && c.pl < S.lp_cut) { c.lp_open = true; this.ev(`Low pressure ${c.pl.toFixed(1)} bar: LP switch opens`, 'warn'); }
          else if (c.lp_open && c.pl > S.lp_cut + 1) c.lp_open = false;
        }
      }
      /* ---- fault rules (generic) */
      rules(dt) {
        const t = this.t;
        for (const n in this.cp) {
          const c = this.cp[n], h = c.starts.length, span = Math.max(600, t);
          const rate = h * 3600 / Math.min(3600, span);
          this.fault('cyc' + n, h >= 4 && rate > 8, rate > 15 ? 'FAIL' : 'WARN', `Compressor ${n} short-cycling`, `${h} starts in the last ${Math.round(Math.min(3600, t) / 60)} min`, 'Minimum off-time / hysteresis in the firmware');
          if (c.run && c.starts.length >= 2) { const prevStop = c.stop_t; if (c.start_t - prevStop < 120 && t - c.start_t < 1) this.fault('quick' + n, true, 'WARN', `Compressor ${n} restarted quickly`, `only ${Math.round(c.start_t - prevStop)} s after stopping`, 'Minimum off-time (e.g. 180 s) before restart'); }
        }
        const starts = Object.values(this.cp).filter(c => c.run && t - c.start_t < 2).length;
        this.fault('both', starts >= 2, 'WARN', 'Two compressors starting together', 'start current adds up', 'Stagger the compressor starts');
        for (let i = 0; i < 9; i++) this.fault('chat' + i, this.toggles[i].length > 6, 'WARN', `R${i + 1} chattering`, `${this.toggles[i].length} switchings in 60 s (${RELAY_LOAD[i + 1]})`, 'Debounce the input that drives it');
        this.fault('iss', this.issue_changes.length > 6, 'WARN', 'Firmware issue changing often', `${this.issue_changes.length} changes in 10 min`, 'Hysteresis / delay on the issue condition');
        this.fault('boot', this.boots > 1, 'WARN', 'Controller restarted', `${this.boots} boots`, 'Check the 12 V supply during the event');
        for (const n in this.cp) { const d = this.th.disc[n]; this.fault('disc' + n, d > 115, 'WARN', `Compressor ${n} discharge hot`, `${d.toFixed(0)} °C`, 'Check condenser fan / gas charge'); }
      }
    }

    /* ---- inspector-like summary for the custom page */
    function catalog() {
      const ONOFF = [[true, 'ON'], [false, 'OFF']], ONOFF1 = [[1, 'ON'], [0, 'OFF']];
      const c = [{ k: 'ui.mains_on', t: 'Mains', o: ONOFF }, { k: 'ui.mains_V', t: 'Mains voltage', n: 'V', def: 200 }, { k: 'ui.mode_switch', t: 'Mode switch', o: [[1, 'Cooling'], [0, 'Charging']] }, { k: 'ui.power', t: 'Unit power (UI)', o: ONOFF1 }, { k: 'ui.board_sw', t: 'Main board switch SW1', o: ONOFF1 }, { k: 'ui.Ta', t: 'Ambient temperature', n: '°C', def: 40 }];
      if (C.supply.phases === 3) ['R (L1)', 'Y (L2)', 'B (L3)'].forEach((p, i) => c.push({ k: 'ui.ph_on.' + i, t: 'Mains phase ' + p, o: ONOFF1 }));
      if (Object.values(C.di).some(d => d.type === 'door')) c.push({ k: 'ui.door_open', t: 'Door', o: [[true, 'open'], [false, 'closed']] });
      if (C.supply.battery) c.push({ k: 'ui.li_V_ocv', t: 'Battery voltage (open circuit)', n: 'V', def: C.supply.battery_V });
      for (let i = 1; i <= 10; i++) if (['level', 'manual'].includes(C.di[i].type)) c.push({ k: 'man.' + i, t: `DI${i} ${C.di[i].name}`, o: [[true, 'closed'], [false, 'open']] });
      for (let i = 1; i <= 5; i++) if (C.temps[i].loc !== 'none') c.push({ k: 'force_t.' + i, t: 'Sensor ' + T_NAME[i], tmp: 1 });
      for (const [k, n] of Object.entries(FAULT_INJ)) c.push({ k: 'finj.' + k, t: 'Fault: ' + n, o: [[true, 'starts'], [false, 'cleared']] });
      return c;
    }
    const FIX_PANEL = { minoff: CR.length > 0, hyst: !!C.supply.battery_sense, onecomp: nComp(C) >= 2 && !!C.supply.inverter };
    return { Sim, cfg: C, SCEN, ISSUE, RELAY_LOAD, DI_NAME, T_NAME, P_NAME, FAULT_INJ, CATALOG: catalog, FIX_PANEL, LOADS, DIS, TEMPS, PRESS, compRelays: () => CR, nComp: () => nComp(C) };
  }
  const api = { build, norm, LOADS, DIS, TEMPS, PRESS, NAME_SETS };
  if (typeof module !== 'undefined') module.exports = api; else G.PlantGen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
