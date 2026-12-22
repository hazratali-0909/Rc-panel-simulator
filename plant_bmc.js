/* plant_bmc.js - "3-phase BMC panel, 2 compressor" (Drg MR-2C-WD-01 Rev B): electrical + thermal model and
   fault rules around the real BMC firmware (RC_Main_Firmware_R3_NO_IOT_USB_V6). Same interface as plant.js. */
(function (G) {
  'use strict';
  const FwEmu = (typeof module !== 'undefined') ? require('./fwemu.js') : G.FwEmu;
  const UiMod = (typeof module !== 'undefined') ? require('./uiemu.js') : G.UiEmuMod;
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;
  // sys struct offsets of this firmware (from its DWARF debug info)
  const OFF = { issue: 206, issue1: 207, issue2: 208, scen: 209, curr: 210, cw1: 220, cw2: 224, SP: 72, DP: 96, DT2: 132, DT3: 136, DT4: 140, DT5: 144, TM1: 148, TM2: 152, DCoolMin: 156, DCVal1: 164, DCVal2: 168 };
  const SCEN = { 0: 'Standby', 1: 'Charging', 2: 'Cooling', 3: 'D_Cooling', 4: 'Defrost', 255: 'Stopped (issue)' };
  const ISSUE = { 0: 'None', 1: 'PS1 open (DI4) - comp 1 high pressure', 2: 'PS2 open (DI5) - comp 2 high pressure', 3: 'High discharge temp (T4/T5 > SP5)',
    4: 'Low battery', 5: 'Phase fault (DI3 open)', 6: 'T1 sensor fail', 7: 'T2 sensor fail', 8: 'T3 sensor fail', 9: 'T4 sensor fail', 10: 'T5 sensor fail' };
  const UI_ISSUE_TEXT = { 1: 'Pres Issue', 2: 'Volt Issue', 3: 'High Temp', 4: 'Low Batt', 5: 'Sense Fail' };
  const RELAY_LOAD = { 1: 'K1 coil → Compressor 1', 2: 'Condenser fan 1', 3: 'K2 coil → Compressor 2', 4: 'Condenser fan 2', 5: 'SV5', 6: 'SV6', 7: 'SV7', 8: 'SV8', 9: 'Agitator (CO)' };
  const DI_NAME = { 1: 'DI1 VPRD2M 28 (phase OK)', 2: 'DI2 MCB 5A aux (protection chain)', 3: 'DI3 VPRD2M 28 (phase OK)', 4: 'DI4 PS1 compressor 1', 5: 'DI5 PS2 compressor 2', 6: 'DI6 (free)' };
  const T_NAME = { 1: 'T1 Milk (S1)', 2: 'T2 Storage coil (S2)', 3: 'T3 Storage (S3)', 4: 'T4 Comp 1 discharge (S4)', 5: 'T5 Comp 2 discharge (S5)' };
  const P_NAME = { 1: 'Pressure sensor (A/0, comp 1 high side assumed)', 2: 'Pressure 2 (not fitted)', 3: 'Pressure 3 (not fitted)' };
  const FAULT_INJ = { fan1_fail: 'Condenser fan 1 failed', fan2_fail: 'Condenser fan 2 failed', comp1_locked: 'Compressor 1 locked rotor', comp2_locked: 'Compressor 2 locked rotor',
    k1_coil_open: 'K1 coil open circuit', k2_coil_open: 'K2 coil open circuit', k1_welded: 'K1 contacts welded', k2_welded: 'K2 contacts welded',
    agitator_fail: 'Agitator motor failed', ps1_stuck_open: 'PS1 stuck open', ps2_stuck_open: 'PS2 stuck open', phase_loss: 'Mains phase B (L3) lost',
    phase_reversal: 'Mains phase sequence reversed', mcb5_trip: 'MCB 5A tripped (DI2 open)', inverter_fail: 'External inverter failed', hlk_fail: '12 V AC-DC converter failed',
    rs485_fail: 'RS485 link UI ↔ main board broken', p1_wire_open: 'Pressure sensor wire broken (4-20 mA)', t1_noise: 'T1 cable noise (reading jumps ±3 °C)',
    low_gas: 'Refrigerant leak (low gas charge)', sv6_stuck: 'SV6 stuck closed', sv8_stuck: 'SV8 stuck closed', mode_switch_float: 'UI mode switch floating', r1_relay_welded: 'Board relay R1 contact welded' };
  const SEV = { FAIL: 0, WARN: 1, INFO: 2 };

  class Breaker {
    constructor() { this.tripped = false; this.heat = 0; this.why = ''; }
    step(I, In, mult, dt) {
      if (this.tripped) return;
      if (I >= mult * In) { this.tripped = true; this.why = `magnetic trip: ${I.toFixed(0)} A >= ${mult} × ${In} A`; return; }
      const r = I / In;
      this.heat = r > 1.05 ? Math.max(0, this.heat + (r * r - 1) * dt) : Math.max(0, this.heat - dt * 0.2);
      if (this.heat > 60) { this.tripped = true; this.why = `thermal trip: ${I.toFixed(1)} A above ${In} A too long`; }
    }
  }
  const newComp = () => ({ k: false, run: false, start_t: null, stop_t: -1e9, locked_since: null, ol_until: 0, starts: [], last_off: 1e9, start_dp: 0, why: '', hp_open: false, pd: 9, ps: 9, no_pull: false });

  class Sim {
    constructor(image, comp, seed, uiImage) { this.image = image; this.comp = comp; this.seed = seed || 12345; this.uiImage = uiImage || null; this.reset(); }
    rand() { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed / 0x7fffffff; }
    v(dev, k) { return +this.comp[dev][k].v; }
    reset() {
      this.t = 0;
      this.ui = { board_sw: 1, ph_on: [1, 1, 1], mains_on: true, mains_V: this.v('mains', 'V_phase'), mode_switch: 1, power: 1, physics: true, ui_on_at_boot: 1, emulate_ui: !!this.uiImage, agt_switch: 0, door_open: false, car_V: 12, li_V_ocv: 0 };
      this.uiEmu = null; this.btnUntil = [0, 0, 0, 0, 0, 0];
      this.force_di = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };
      this.force_t = { 1: null, 2: null, 3: null, 4: null, 5: null };
      this.force_p = { 1: null, 2: null, 3: null };
      this.finj = {}; for (const k in FAULT_INJ) this.finj[k] = false;
      const Ta = this.v('plant', 'T_ambient'), m = this.v('storage', 'mass_kg');
      this.T = { 1: 30, 2: 8, 3: 8, 4: Ta, 5: Ta }; this.P = { 1: 6 + this.v('plant', 'P_per_C') * Ta, 2: 6 + this.v('plant', 'P_per_C') * Ta };
      this.H = 8 * 4.19 * m; this.ice = 0; this.fill_t = 0; this.milk_cooled_t = null;
      this.cp = [newComp(), newComp()];
      this.k0 = false; this.vprd_ok = false; this.vprd_timer = 0; this.vprd_on_at = null; this.vprd_started = false;
      this.inv_trip_until = 0; this.inv_over_t = 0; this.q1 = new Breaker(); this.q2 = new Breaker(); this.mcb5 = new Breaker();
      this.ctrl_on = false; this.emu = null; this.VL = 0; this.Vph = [0, 0, 0]; this.I = {}; this.Iph = [0, 0, 0]; this.relays = Array(9).fill(false); this.prev = Array(9).fill(false);
      this.toggles = Array.from({ length: 9 }, () => []); this.issue_changes = []; this.last_issue = 0; this.last_scen = 0;
      this.fw = { issue: 0, scen: 0, curr: 0, pwr: 0, compwait: 0, sw: 1 }; this.events = []; this.faults = {}; this.hist = [];
      this.next_float = 0; this.boots = 0; this.src = 'none'; this.li_V = 0; this.I_batt = 0; this.I12 = 0;
      this.di = {}; this.temps = { ...this.T }; this.press = { 1: null, 2: null, 3: null }; this.relay_I = {}; this.acin_I = 0;
      this.agit_on = false; this.evn = 0; this.mode = ['', '']; this.chg_on = false; this.sense = null; this.frost = 0;
      // Refer-compatible fields used by shared code
      this.k1 = false; this.comp_run = false; this.comp_start_t = null; this.comp_starts = []; this.comp_ol_until = 0; this.ps1_open = false;
      this.ev('Simulation reset (BMC panel)');
    }
    ev(text, kind = 'info') { if (/^Compressor (\d )?start/.test(text)) this.compStarts = (this.compStarts || 0) + 1; this.events.push({ t: +this.t.toFixed(1), kind, text }); if (this.events.length > 500) this.events.shift(); }
    fault(id, active, sev, title, detail, fix = '') {
      const f = this.faults[id];
      if (active) {
        if (!f || !f.active) {
          this.faults[id] = { id, sev, title, detail, fix, active: true, first: f ? f.first : +this.t.toFixed(1), last: +this.t.toFixed(1), count: f ? f.count + 1 : 1 };
          this.ev(`${sev}: ${title} - ${detail}`, sev.toLowerCase());
        } else { f.detail = detail; f.last = +this.t.toFixed(1); }
      } else if (f && f.active) f.active = false;
    }
    remote() { return 'not available: this firmware has no IoT / remote commands'; }
    ctrlPower(on) {
      if (on && !this.ctrl_on) {
        this.emu = new FwEmu.FirmwareEmu(this.image); this.emu_t0 = this.t; this.ctrl_on = true; this.boots++; this.ui_boot_pending = true; this.evn = 0;
        this.ev('Controller powered: firmware boots' + (this.boots > 1 ? ' (again)' : ''));
        if (this.ui.emulate_ui && this.uiImage) { this.uiEmu = new (UiMod || G.UiEmuMod).UiEmu(this.uiImage); this.uiEmu.mainEmu = this.emu; this.ui_boot_pending = false; this.ev('UI board firmware boots (own CPU, Modbus master)'); }
      } else if (!on && this.ctrl_on) { this.ctrl_on = false; this.emu = null; this.uiEmu = null; this.ev(this.ui.board_sw === 0 && this.conv_ok ? 'Main board power switch SW1 OFF: main + UI board off, all relays off' : 'Controller lost 12 V supply: firmware stopped, all relays off', 'warn'); }
    }
    fillMilk(litres) {
      const vol = this.v('milk', 'volume_L'), Tin = this.v('milk', 'T_fill'), f = Math.min(1, litres / vol);
      this.T[1] = this.T[1] * (1 - f) + Tin * f; this.fill_t = this.t; this.milk_cooled_t = null;
      this.ev(`Milk filled: ${litres} L at ${Tin} °C, tank now ${this.T[1].toFixed(1)} °C`);
    }
    storageT() {
      const m = this.v('storage', 'mass_kg'), L = 334 * m;
      if (this.H >= 0) { this.ice = 0; return this.H / (4.19 * m); }
      if (this.H >= -L) { this.ice = -this.H / L; return 0; }
      this.ice = 1; return (this.H + L) / (2.1 * m);
    }
    step(dt) {
      const c = this, ui = this.ui, fi = this.finj; this.t += dt; const t = this.t;
      // ---- mains, VPRD2M (3-phase mode), K0
      const Vm = ui.mains_on ? ui.mains_V : 0;
      const po = ui.ph_on || [1, 1, 1], ph = [po[0] ? Vm : 0, po[1] ? Vm : 0, fi.phase_loss || !po[2] ? 0 : Vm]; this.mainsPh = ph;
      const uv = c.v('vprd2m', 'UV_trip'), ov = c.v('vprd2m', 'OV_trip'), hy = c.v('vprd2m', 'hyst'), vop = c.v('vprd2m', 'V_operate_min');
      const vprdPowered = Math.max(...ph) >= vop;
      let healthy = ph.every(v => (uv + (this.vprd_ok ? 0 : hy)) <= v && v <= (ov - (this.vprd_ok ? 0 : hy))) && !fi.phase_reversal;
      if (!vprdPowered) { if (this.vprd_ok || this.vprd_started) this.ev('VPRD2M lost supply: contacts open', 'warn'); this.vprd_ok = false; this.vprd_timer = 0; this.vprd_on_at = null; this.vprd_started = false; }
      else if (this.vprd_on_at === null) this.vprd_on_at = t;
      if (!vprdPowered || t - this.vprd_on_at < c.v('vprd2m', 'power_on_delay')) { /* contacts open */ }
      else if (!this.vprd_started) { this.vprd_started = true; this.vprd_ok = healthy; this.vprd_timer = 0; this.ev(`VPRD2M power-on delay over: ${healthy ? 'healthy, contacts closed' : 'fault (' + this.vprdWhy(ph) + '), contacts open'}`, healthy ? 'info' : 'warn'); }
      else if (healthy !== this.vprd_ok) {
        this.vprd_timer += dt;
        if (this.vprd_timer >= (healthy ? c.v('vprd2m', 'recovery_delay') : c.v('vprd2m', 'trip_delay'))) { this.vprd_ok = healthy; this.vprd_timer = 0; this.ev(`VPRD2M ${healthy ? 'healthy, contacts closed' : 'TRIPPED (' + this.vprdWhy(ph) + '), contacts open'}`, healthy ? 'info' : 'warn'); }
      } else this.vprd_timer = 0;
      const k0coil = this.vprd_ok ? ph[2] : 0;     // L3 -> VPRD 18 -> 15 -> K0 A1
      if (this.k0 && k0coil < c.v('K0', 'dropout_V')) { this.k0 = false; this.ev('K0 opened (no coil supply through VPRD2M)', 'warn'); }
      else if (!this.k0 && k0coil >= c.v('K0', 'pickup_V')) { this.k0 = true; this.ev('K0 closed: mains to inverter input'); }
      // ---- source: inverter (passes mains through when K0 closed)
      const invOk = !fi.inverter_fail && t >= this.inv_trip_until;
      const Iprev = this.Iph[0];
      let Vs = 0, Rs = 0, src = 'none';
      if (this.k0 && c.v('inverter', 'bypass_when_mains') >= 1) { Vs = Math.min(...ph); Rs = c.v('mains', 'R_source'); src = 'mains (K0 → inverter bypass)'; }
      else if (invOk) { Vs = c.v('inverter', 'V_out'); Rs = 0.3; src = 'inverter (own battery)'; }
      this.src = src;
      const VL = this.q2.tripped ? 0 : Math.max(0, Vs - Iprev * Rs); this.VL = VL;
      this.Vph = this.q2.tripped ? [0, 0, 0] : [VL, Math.max(0, Vs - this.Iph[1] * Rs), Math.max(0, Vs - this.Iph[2] * Rs)];
      this.conv_ok = !fi.hlk_fail && VL >= c.v('ctrl_supply', 'V_in_min') && VL <= c.v('ctrl_supply', 'V_in_max') + 40;
      this.ctrlPower(this.conv_ok && this.ui.board_sw !== 0);
      if (ui.physics) this.thermal(dt);
      // ---- inputs
      const vprdC = this.vprd_ok && vprdPowered;
      const di = { 1: vprdC, 2: !fi.mcb5_trip && !this.mcb5.tripped, 3: vprdC, 4: !this.cp[0].hp_open && !fi.ps1_stuck_open, 5: !this.cp[1].hp_open && !fi.ps2_stuck_open, 6: false };
      for (const i in this.force_di) if (this.force_di[i] !== null) di[i] = !!this.force_di[i];
      const temps = {}; for (let i = 1; i <= 5; i++) temps[i] = this.force_t[i] !== null ? this.force_t[i] : Math.round(this.T[i] * 10) / 10;
      if (fi.t1_noise && this.force_t[1] === null) { if (t >= (this.next_noise || 0)) { this.next_noise = t + 0.5 + this.rand() * 2; this.noise = (this.rand() * 2 - 1) * 3; } temps[1] = Math.round((this.T[1] + (this.noise || 0)) * 10) / 10; }
      const press = { 1: fi.p1_wire_open ? null : this.P[1], 2: null, 3: null };
      for (const i in this.force_p) if (this.force_p[i] !== null) press[i] = this.force_p[i];
      this.di = di; this.temps = temps; this.press = press; this.li_V = 0;
      let relays;
      if (this.ctrl_on) {
        const e = this.emu, I = e.inputs;
        for (let i = 1; i <= 6; i++) I.di[i] = di[i];
        for (let i = 1; i <= 5; i++) I.temp[i] = +temps[i];
        for (const i of [1, 2, 3]) { if (press[i] === null) { I.pressure[i] = 0; I.pstat[i] = 1; } else { I.pressure[i] = +press[i]; I.pstat[i] = 0; } }
        I.dc[1] = 12.0; I.dc[2] = 0; I.adcPin = null;     // 12V terminal tied to V+ (control supply), 72V terminal not used
        if (this.ui_boot_pending && t - this.emu_t0 > 1.5) { this.ui_boot_pending = false; ui.power = ui.ui_on_at_boot ? 1 : 0; this.ev('UI board boots: power ' + (ui.power ? 'ON' : 'OFF')); }
        let sw = ui.mode_switch;
        if (fi.mode_switch_float) { if (t >= this.next_float) { this.next_float = t + 1 + this.rand() * 24; this.fval = this.rand() < 0.5 ? 0 : 1; } sw = this.fval ?? sw; }
        const fwms = Math.round((t - this.emu_t0) * 1000);
        if (this.uiEmu) {
          const u = this.uiEmu; u.mainEmu = fi.rs485_fail ? null : e;
          for (let b = 1; b <= 5; b++) u.buttons[b] = t < this.btnUntil[b] ? 1 : 0;
          u.buttons[6] = sw;
          e.runUntil(fwms); u.runUntil(fwms);
          const pw = u.u8('current_power_state'); if (pw !== null) ui.power = pw;
        } else {
          if (t - this.emu_t0 > 1) { e.modbus(0, ui.power); e.modbus(22, sw); }
          e.runUntil(fwms);
        }
        const a = e.sysAddr();
        const cw1 = e.rd32(a + e.so('sys.CompWait1', OFF.cw1)), cw2 = e.rd32(a + e.so('sys.CompWait2', OFF.cw2));
        this.fw = { issue: e.rd8(a + e.so('sys.Issue', OFF.issue)), scen: e.rd8(a + e.so('sys.Scenario', OFF.scen)), curr: e.rd8(a + e.so('sys.CurrScenario', OFF.curr)), compwait: Math.max(cw1, cw2), cw: [cw1, cw2], i1: e.rd8(a + e.so('sys.Issue1', OFF.issue1)), i2: e.rd8(a + e.so('sys.Issue2', OFF.issue2)), pwr: e.rd8(e.syms.current_power_state), sw };
        relays = e.relays.slice(); if (this.fx) relays = Fix.relays(this, relays, t, [0, 2]); if (fi.r1_relay_welded && this.r1_was_on) relays[0] = true; if (relays[0]) this.r1_was_on = true;
        for (; this.evn < e.evlog.length; this.evn++) this.ev('Firmware log: ' + e.evlog[this.evn][1]);
      } else { relays = Array(9).fill(false); if (this.fx) Fix.relays(this, relays, t, [0, 2]); this.fw = { issue: 0, scen: 0, curr: 0, compwait: 0, cw: [0, 0], pwr: 0, sw: ui.mode_switch }; }
      this.relays = relays;
      for (let i = 0; i < 9; i++) {
        if (relays[i] !== this.prev[i]) { this.toggles[i].push(t); this.ev(`R${i + 1} ${relays[i] ? 'ON ' : 'OFF'} (${RELAY_LOAD[i + 1]})`); }
        while (this.toggles[i].length && t - this.toggles[i][0] > 60) this.toggles[i].shift();
      }
      this.loads(dt);
      this.prev = relays.slice();
      const Itot = this.Iph[0];
      this.q2.step(Math.max(...this.Iph), c.v('Q25', 'In'), c.v('Q25', 'curve_mult'), dt);
      if (src.startsWith('inverter')) {
        const VA = this.Iph.reduce((a, b) => a + b, 0) * VL, Imax = c.v('inverter', 'I_phase_max'), sm = c.v('inverter', 'P_surge') / c.v('inverter', 'P_rated');
        const Ipk = Math.max(...this.Iph), ph = 'RYB'[this.Iph.indexOf(Ipk)];
        if (VA > c.v('inverter', 'P_surge')) this.invTrip(`surge ${VA.toFixed(0)} VA > ${c.v('inverter', 'P_surge')} VA`);
        else if (Ipk > Imax * sm) this.invTrip(`phase ${ph} surge ${Ipk.toFixed(1)} A > ${(Imax * sm).toFixed(1)} A`);
        else if (VA > c.v('inverter', 'P_rated') || Ipk > Imax) { this.inv_over_t += dt; if (this.inv_over_t > c.v('inverter', 'surge_time')) this.invTrip(VA > c.v('inverter', 'P_rated') ? `overload ${VA.toFixed(0)} VA > ${c.v('inverter', 'P_rated')} VA for ${this.inv_over_t.toFixed(1)} s` : `phase ${ph} overload ${Ipk.toFixed(1)} A > ${Imax} A (nameplate) for ${this.inv_over_t.toFixed(1)} s`); }
        else this.inv_over_t = 0;
      }
      // Refer-compatible summary fields
      this.k1 = this.cp[0].k; this.comp_run = this.cp[0].run || this.cp[1].run; this.comp_start_t = (this.cp[0].start_t ?? this.cp[1].start_t);
      this.ps1_open = this.cp[0].hp_open; this.comp_starts = this.cp[0].starts.concat(this.cp[1].starts);
      this.dtLast = dt; this.rules(dt);
      if (!this.hist.length || t - this.hist[this.hist.length - 1].t >= 1) {
        let R = 0; for (let i = 0; i < 9; i++) if (relays[i]) R |= 1 << i;
        this.hist.push({ t: +t.toFixed(1), T1: temps[1], T2: temps[2], T3: temps[3], T4: temps[4], T5: temps[5], P1: +this.P[1].toFixed(2), P2: +this.P[2].toFixed(2),
          VL: +VL.toFixed(1), I: +Itot.toFixed(2), li: +(this.ice * 100).toFixed(0), scen: this.fw.scen, issue: this.fw.issue, R });
        if (this.hist.length > 7200) this.hist.shift();
      }
      if (this.fw.issue !== this.last_issue) { this.ev(`Firmware issue → ${this.fw.issue} (${ISSUE[this.fw.issue] || '?'})`, this.fw.issue ? 'warn' : 'info'); this.issue_changes.push(t); this.last_issue = this.fw.issue; }
      while (this.issue_changes.length && t - this.issue_changes[0] > 600) this.issue_changes.shift();
      if (this.fw.scen !== this.last_scen) { this.ev(`Firmware scenario → ${SCEN[this.fw.scen] ?? this.fw.scen}`); this.last_scen = this.fw.scen; }
    }
    vprdWhy(ph) { if (this.finj.phase_reversal) return 'phase sequence'; if (ph.some(v => v < 50)) return 'phase missing'; const lo = Math.min(...ph), hi = Math.max(...ph); return lo < this.v('vprd2m', 'UV_trip') ? `under-voltage ${lo.toFixed(0)} V` : hi > this.v('vprd2m', 'OV_trip') ? `over-voltage ${hi.toFixed(0)} V` : 'out of range'; }
    invTrip(why) {
      this.inv_trip_until = this.t + 10; this.inv_over_t = 0;
      this.ev(`Inverter shut down: ${why}. Restarts in 10 s`, 'fail');
      this.fault('inv_trip', true, 'FAIL', 'Inverter overload trip', why, 'Inverter surge rating must cover the compressor LRA (3-phase) plus running loads');
    }
    // which path each compressor uses (from the solenoid valves the firmware opens)
    path(i) {
      const R = this.relays, fi = this.finj;
      const sv5 = R[4], sv6 = R[5] && !fi.sv6_stuck, sv7 = R[6], sv8 = R[7] && !fi.sv8_stuck;
      if (sv6) return { evap: 'milk', cond: 'storage' };
      if (sv8) return { evap: 'milk', cond: 'air' };
      if (sv5 || sv7) return { evap: 'storage', cond: 'air' };
      return { evap: 'none', cond: 'air' };
    }
    fanOk(i) { const R = this.relays, fi = this.finj; return i === 0 ? (R[1] && !fi.fan1_fail) : (R[3] && !fi.fan2_fail); }
    loads(dt) {
      const c = this, fi = this.finj, t = this.t, R = this.relays, I = {}, Vn = 230, VL = this.VL;
      const jon = R.map((r, i) => r && !this.prev[i]);
      const L1 = []; let I3 = 0;
      for (const i of [0, 1]) {
        const C = this.cp[i], ri = i === 0 ? 0 : 2, K = i === 0 ? 'K1' : 'K2', coilOk = !fi[i === 0 ? 'k1_coil_open' : 'k2_coil_open'], welded = fi[i === 0 ? 'k1_welded' : 'k2_welded'];
        if (R[ri] && coilOk && VL > 0) I[`R${ri + 1} ${K} coil`] = ((jon[ri] || !C.k) ? c.v(K, 'coil_VA_inrush') : c.v(K, 'coil_VA_hold')) / Math.max(VL, 1);
        if (welded && C.k) { /* stays closed */ }
        else if (C.k && (!R[ri] || !coilOk || VL < c.v(K, 'dropout_V'))) { C.k = false; if (R[ri] && VL > 0 && VL < c.v(K, 'dropout_V')) this.ev(`${K} dropped out: coil ${VL.toFixed(0)} V`, 'warn'); }
        else if (!C.k && R[ri] && coilOk && VL >= c.v(K, 'pickup_V')) C.k = true;
        C.no_pull = R[ri] && !C.k;
        let cI = 0; const Vmin = Math.min(...this.Vph);
        if (C.k && Vmin > 0 && t >= C.ol_until) {
          if (!C.run && C.start_t === null) {
            C.start_t = t; const off = t - C.stop_t; C.starts.push(t); C.last_off = off; C.start_dp = C.pd - C.ps;
            this.ev(`Compressor ${i + 1} start (${off > 1e8 ? 'first start' : 'was off ' + off.toFixed(0) + ' s'}, ${Vmin.toFixed(0)} V/phase)`);
          }
          const starting = C.start_t !== null && !C.run;
          const locked = fi[i === 0 ? 'comp1_locked' : 'comp2_locked'];
          const stall = locked || Vmin < c.v('compressor', 'V_min_start') || (starting && C.start_dp > c.v('compressor', 'start_dp_max'));
          if (starting) {
            cI = c.v('compressor', 'LRA') * Vmin / Vn;
            if (!stall && t - C.start_t >= c.v('compressor', 'start_time')) { C.run = true; C.locked_since = null; }
            else if (stall) {
              if (C.locked_since === null) { C.locked_since = t; C.why = locked ? 'locked rotor (injected)' : Vmin < c.v('compressor', 'V_min_start') ? `low voltage ${Vmin.toFixed(0)} V` : `pressures not equalised (${C.start_dp.toFixed(1)} bar)`; this.ev(`Compressor ${i + 1} cannot start: ${C.why}. Drawing LRA`, 'fail'); }
              if (t - C.locked_since >= c.v('compressor', 'overload_trip_s')) {
                C.ol_until = t + 120; C.start_t = null; C.stop_t = t; this.ev(`Compressor ${i + 1} internal overload tripped (cools down 120 s)`, 'fail');
                this.fault('comp_ol' + i, true, 'FAIL', `Compressor ${i + 1} overload trip`, `Locked rotor for ${c.v('compressor', 'overload_trip_s')} s: ${C.why}`, 'Check supply voltage at start, pressure equalisation time (min off time) and compressor');
              }
            }
          } else { cI = c.v('compressor', 'RLA') * Math.sqrt(Vn / Math.max(Vmin, 1)) * (fi.low_gas ? 0.8 : 1) * (this.mode[i] === 'hot' ? 1.3 : 1); }
        } else {
          if (C.run || C.start_t !== null) { if (C.run) this.ev(`Compressor ${i + 1} stopped`); C.stop_t = t; }
          C.run = false; C.start_t = null;
        }
        if (cI) I[`Compressor ${i + 1} (${K}, per phase)`] = cI;
        I3 += cI;
      }
      const ac = (name, idx, Irun, mult, failed) => { if (R[idx] && VL > 0) I[name] = Irun * ((jon[idx] || failed) ? mult : 1) * VL / Vn; };
      ac('R2 Condenser fan 1', 1, c.v('cond_fan', 'I_run'), c.v('cond_fan', 'inrush_mult'), fi.fan1_fail);
      ac('R4 Condenser fan 2', 3, c.v('cond_fan', 'I_run'), c.v('cond_fan', 'inrush_mult'), fi.fan2_fail);
      [['SV5', 4], ['SV6', 5], ['SV7', 6], ['SV8', 7]].forEach(([k, idx]) => { if (R[idx] && VL > 0) I[`R${idx + 1} ${k} coil`] = (jon[idx] ? c.v('sv', 'VA_inrush') : c.v('sv', 'VA_hold')) / Math.max(VL, 1); });
      const agReq = (R[8] || this.ui.agt_switch) && VL > 0;
      this.agit_on = agReq && !fi.agitator_fail;
      if (agReq) I[(R[8] ? 'R9' : 'AGT switch') + ' Agitator'] = c.v('agitator', 'I_run') * (fi.agitator_fail ? c.v('agitator', 'inrush_mult') : (jon[8] ? c.v('agitator', 'inrush_mult') : 1));
      const nc = R.filter(Boolean).length;
      this.I12 = c.v('ctrl_supply', 'I_board') + nc * c.v('ctrl_supply', 'I_relay_coil');
      if (this.ctrl_on && VL > 0) I['Control supply (12 V)'] = 12.5 * this.I12 / c.v('ctrl_supply', 'efficiency') / VL;
      this.I = I;
      this.relay_I = {}; for (let i = 1; i <= 9; i++) this.relay_I[i] = Object.entries(I).filter(([k]) => k.startsWith(`R${i} `)).reduce((a, [, v]) => a + v, 0);
      this.acin_I = Object.values(this.relay_I).reduce((a, b) => a + b, 0);
      const single = Object.entries(I).filter(([k]) => !k.startsWith('Compressor')).reduce((a, [, v]) => a + v, 0);
      this.Iph = [I3 + single, I3, I3];
    }
    thermal(dt) {
      const c = this, fi = this.finj, T = this.T, P = this.P, Ta = c.v('plant', 'T_ambient'), m = dt / 60;
      const Cm = c.v('milk', 'volume_L') * 3.9;               // kJ/K
      let Qmilk = c.v('milk', 'UA_W_K') * (Ta - T[1]) / 1000;     // kW into milk
      let Qst = c.v('storage', 'UA_W_K') * (Ta - T[3]) / 1000;    // kW into storage
      const T3 = this.storageT();
      for (const i of [0, 1]) {
        const C = this.cp[i], run = C.run, p = this.path(i), Q0 = c.v('compressor', 'Q_kW') * (fi.low_gas ? 0.3 : 1);
        let Tcond = Ta, mode = 'off';
        if (run) {
          if (p.evap === 'none') { Tcond = Ta + 5; mode = 'noflow'; }
          else if (p.cond === 'storage') { Tcond = T3 + 12; mode = 'storage'; }
          else if (this.fanOk(i)) { Tcond = Ta + 13; mode = 'air'; }
          else { Tcond = Ta + 40; mode = 'hot'; }
          let Q = p.evap === 'none' ? 0 : Q0 * (mode === 'hot' ? 0.6 : 1);
          if (p.evap === 'milk') Q *= this.agit_on ? 1 : c.v('milk', 'agitate_eff');
          if (p.evap === 'storage') Q *= c.v('storage', 'charge_frac');
          if (p.evap === 'milk') Qmilk -= Q; else if (p.evap === 'storage') Qst -= Q;
          if (p.cond === 'storage') Qst += Q * c.v('storage', 'cond_gain');
          // discharge pressure / temperature
          const pdT = 6 + c.v('plant', 'P_per_C') * Tcond;
          C.pd += (pdT - C.pd) * Math.min(1, dt / (mode === 'hot' ? 60 : 20));
          C.ps += ((p.evap === 'none' ? 0.3 : fi.low_gas ? 0.4 : (p.evap === 'storage' ? 1.2 : 2.5)) - C.ps) * Math.min(1, dt / 20);
          const Td = Tcond + 25 + (fi.low_gas ? 30 : 0) + (p.evap === 'none' ? 50 : 0);
          T[4 + i] += (Td - T[4 + i]) * Math.min(1, dt / 90);
        } else {
          const eq = 6 + c.v('plant', 'P_per_C') * (Ta - 5) * 0.6;
          C.pd += (eq - C.pd) * Math.min(1, dt / 90); C.ps += (eq - C.ps) * Math.min(1, dt / 90);
          T[4 + i] += (Ta - T[4 + i]) * Math.min(1, dt / 900);
        }
        this.mode[i] = run ? mode : '';
        if (!C.hp_open && C.pd >= c.v('plant', 'HP_cutout_bar')) { C.hp_open = true; this.ev(`PS${i + 1} opened: high pressure ${C.pd.toFixed(1)} bar`, 'warn'); }
        else if (C.hp_open && C.pd <= c.v('plant', 'HP_reset_bar')) { C.hp_open = false; this.ev(`PS${i + 1} closed again (${C.pd.toFixed(1)} bar)`); }
      }
      P[1] = this.cp[0].pd; P[2] = this.cp[1].pd;
      T[1] += Qmilk * dt / Cm;
      this.H += Qst * dt;
      T[3] = this.storageT();
      const charging = this.cp.some((C, i) => C.run && this.path(i).evap === 'storage'), condSt = this.cp.some((C, i) => C.run && this.path(i).cond === 'storage');
      const t2target = charging ? Math.max(-30, T[3] - 12 - 12 * this.ice) : condSt ? T[3] + 5 : T[3];
      T[2] += (t2target - T[2]) * Math.min(1, dt / 120);
      if (this.fill_t !== null && this.milk_cooled_t === null && T[1] <= 4) { this.milk_cooled_t = this.t; this.ev(`Milk reached 4 °C after ${((this.t - this.fill_t) / 60).toFixed(0)} min`); }
    }
    compat() { // inverter vs compressors per phase, from the component values only
      const c = this, V = c.v('inverter', 'V_out') || 230;
      const other = 2 * (c.v('cond_fan', 'I_run') || 0) + (c.v('agitator', 'I_run') || 0) + 2 * (c.v('sv', 'VA_hold') || 22) / 230 + 0.1;
      const LRA = c.v('compressor', 'LRA'), RLA = c.v('compressor', 'RLA'), Imax = c.v('compressor', 'I_max_oper') || RLA;
      const Iph = c.v('inverter', 'I_phase_max') || c.v('inverter', 'P_rated') / 3 / V, Isurge = Iph * c.v('inverter', 'P_surge') / c.v('inverter', 'P_rated');
      const need1 = LRA + other, need2 = LRA + RLA + other, runA = 2 * RLA + other, runMaxA = 2 * Imax + other;
      const tNeed = Math.max(0.5, c.v('compressor', 'start_time') || 0.5), tGive = c.v('inverter', 'surge_time');
      const okStart = need1 <= Isurge && tGive >= tNeed, okStart2 = need2 <= Isurge, okRun = runA <= Iph, okRunMax = runMaxA <= Iph;
      const tr = c.v('inverter', 'transfer_ms'), okTr = tr === undefined || tr <= 10;
      const chA = c.v('inverter', 'charger_A_dc') || 0, chAC = chA * c.v('inverter', 'V_dc') / 0.9 / (3 * V), inA = runA + chAC, inMax = c.v('inverter', 'I_in_phase'), okIn = !inMax || inA <= inMax;
      return { V, other, need1, need2, Isurge, Iph, runA, runMaxA, tNeed, tGive, okStart, okStart2, okRun, okRunMax, okTr, okIn, needVA: need1 * V * 3, surgeVA: c.v('inverter', 'P_surge'),
        transfer: tr === undefined ? 'not given' : `${tr} ms (needs ≤ 10 ms: contactors K1/K2 drop out after about 10-20 ms without voltage)`,
        input: `Mains input while both compressors run + charger ${chA} A DC: ${inA.toFixed(1)} A per phase (${runA.toFixed(1)} A load + ${chAC.toFixed(1)} A charger); inverter input rating ${inMax} A`,
        start: `One compressor start needs ${need1.toFixed(0)} A per phase (LRA ${LRA} A + R-phase loads ${other.toFixed(1)} A) for ≥ ${tNeed.toFixed(1)} s; inverter gives ${Isurge.toFixed(1)} A per phase (${c.v('inverter', 'P_surge') / 1000} kVA) for ${tGive} s`,
        start2: `Compressor 2 starting while compressor 1 runs needs ${need2.toFixed(0)} A per phase; inverter gives ${Isurge.toFixed(1)} A`,
        run: `Both compressors running: ${runA.toFixed(1)} A per phase normal, up to ${runMaxA.toFixed(1)} A (2 × max ${Imax} A + loads); inverter rated ${Iph} A per phase` };
    }
    rules() {
      const c = this, t = this.t, R = this.relays, F = this.fault.bind(this), imax = c.v('board_relay', 'I_contact_max'), fi = this.finj, fw = this.fw;
      { const k = this.compat(); this.cmp = k;
        F('inv_compat', !k.okStart, 'FAIL', 'Inverter not compatible with these compressors (start)', k.start + ' → inverter trips on every compressor start on battery', `Inverter surge ≥ ${k.need1.toFixed(0)} A per phase for ≥ 1 s, or soft starters (and only one compressor on battery)`);
        F('inv_compat2', k.okStart && !k.okStart2, 'WARN', 'Inverter cannot start compressor 2 while compressor 1 runs', k.start2, 'On battery run one compressor only');
        F('inv_compat_run', !k.okRun || !k.okRunMax, !k.okRun ? 'FAIL' : 'WARN', 'Inverter too small for both compressors running', k.run, 'On battery run one compressor only, or larger inverter');
        F('inv_transfer', !k.okTr, 'WARN', 'Inverter transfer time too long', k.transfer, 'Online (double conversion) inverter or ≤ 10 ms changeover');
        F('inv_input', !k.okIn, 'WARN', 'Inverter input above its rating while charging', k.input, 'Lower the charger current or limit it while the compressors run'); }
      this.ovt = this.ovt || {}; this.nft = this.nft || [0, 0];
      for (let i = 1; i <= 9; i++) { const Ii = this.relay_I[i] || 0; this.ovt[i] = Ii > imax ? (this.ovt[i] || 0) + this.dtLast : 0; F('relay_I_' + i, this.ovt[i] >= 1.5, 'FAIL', `R${i} contact overload`, `${Ii.toFixed(1)} A through R${i} (${RELAY_LOAD[i]}) > ${imax} A rating`, 'Use an interposing contactor for this load'); }
      for (const i of [0, 1]) {
        const C = this.cp[i], n = i + 1;
        while (C.starts.length && t - C.starts[0] > 3600) C.starts.shift();
        const recent = C.starts.length && t - C.starts[C.starts.length - 1] < 5;
        F('short' + n, !!(recent && C.last_off < c.v('compressor', 'min_off_time')), 'WARN', `Compressor ${n} short-cycle`, `Restarted after only ${C.last_off.toFixed(0)} s off (needs >= ${c.v('compressor', 'min_off_time')} s)`, 'Minimum off-time in firmware');
        F('starts' + n, C.starts.length > c.v('compressor', 'max_starts_hour'), 'WARN', `Too many compressor ${n} starts`, `${C.starts.length} starts in the last hour`);
        F('nopull' + n, C.no_pull && this.VL > 0, 'FAIL', `K${n} commanded but not closed`, `R${n === 1 ? 1 : 3} is ON but K${n} does not pull in`, 'Check the coil and its wiring');
        F('welded' + n, fi[`k${n}_welded`] && C.k && !R[n === 1 ? 0 : 2], 'FAIL', `Compressor ${n} runs with its relay OFF`, `K${n} contacts welded: firmware cannot stop compressor ${n}`, `Replace K${n}; add auxiliary contact feedback`);
        F('hot' + n, this.mode[i] === 'hot', 'FAIL', `Compressor ${n} running without condenser cooling`, `Air condenser fan ${n} is ${R[n === 1 ? 1 : 3] ? 'failed' : 'OFF'}: discharge ${this.T[4 + i].toFixed(0)} °C, high side ${C.pd.toFixed(1)} bar`, 'Check fan, firmware fan output and PS settings');
        this.nft[i] = this.mode[i] === 'noflow' ? this.nft[i] + this.dtLast : 0;
        F('noflow' + n, this.nft[i] >= 5, 'FAIL', `Compressor ${n} running with no solenoid valve open`, 'No refrigerant path: suction pulls down, discharge temperature rises', 'Check SV coils and the firmware valve pattern');
        F('hp' + n, C.hp_open, 'WARN', `PS${n} open (high pressure comp ${n})`, `${C.pd.toFixed(1)} bar >= cut-out. Firmware issue ${n} stops BOTH compressors`, 'Note: one compressor trip stops the whole system in this firmware');
      }
      F('both_start', this.cp.every(C => C.start_t !== null && !C.run), 'WARN', 'Both compressors starting together', 'Two LRA inrushes at the same time', 'Firmware staggers starts; check after a power return');
      F('agit', (this.cp[0].run || this.cp[1].run) && this.path(0).evap === 'milk' && !this.agit_on, 'WARN', 'Milk cooling without agitation', fi.agitator_fail ? 'Agitator failed: milk stratifies, cooling is slow and T1 reads only the bottom layer' : 'Agitator not running while cooling milk', 'Check agitator motor and CO relay wiring');
      F('agit_fail', fi.agitator_fail && (R[8] || this.ui.agt_switch), 'FAIL', 'Agitator motor failed', 'R9 is ON but the agitator does not turn (stalled current)');
      F('phase', this.ui.mains_on && !this.vprd_ok && this.vprd_started, 'WARN', 'Mains phase fault: VPRD2M tripped', `K0 open, panel runs on the inverter. DI1/DI3 open → firmware issue 5 (UI shows "Sense Fail")`, 'Check phases / sequence; VPRD2M settings');
      F('ui_text', this.ctrl_on && [2, 5].includes(fw.issue) || fw.issue >= 6, 'WARN', 'UI shows a different issue name', `Firmware issue ${fw.issue} = ${ISSUE[fw.issue]}, but the UI text for ${fw.issue} is "${UI_ISSUE_TEXT[fw.issue] || '(none)'}"`, 'Align UI issue strings with this main firmware');
      F('mcb5', fi.mcb5_trip, 'WARN', 'MCB 5A tripped → DI2 open', 'Firmware no longer uses Cooling (ice bank) and goes to D_Cooling', 'Confirm which circuit MCB 5A protects');
      F('q2', this.q2.tripped, 'FAIL', 'MCB 25A tripped', this.q2.why, 'Find the overload/short, then reset');
      F('ctrl_off', !this.ctrl_on, 'WARN', this.ui.board_sw === 0 && this.conv_ok ? 'Main board switched OFF (SW1)' : 'Controller has no supply', this.ui.board_sw === 0 && this.conv_ok ? 'Board power switch SW1 is OFF: main board + UI board off, all relays off, no cooling. 12 V converter itself is OK' : (fi.hlk_fail ? '12 V converter failed' : `AC IN ${this.VL.toFixed(0)} V`) + `: firmware stopped, all relays off (${this.boots} boots so far)`);
      F('inv_trip', t < this.inv_trip_until, 'FAIL', 'Inverter overload trip', 'Inverter restarting');
      F('sensor', fw.issue >= 6 && fw.issue <= 10, 'WARN', 'Firmware reports a sensor fault', ISSUE[fw.issue] || '');
      F('issue_cycle', this.issue_changes.length >= 6, 'WARN', 'Firmware issue keeps cycling', `Issue changed ${this.issue_changes.length} times in 10 min`);
      F('rs485', fi.rs485_fail && !!this.uiEmu, 'WARN', 'RS485 link UI ↔ main board broken', 'UI buttons and SW6 no longer reach the main board; main keeps the last values', 'Check DB9 cable');
      F('pwire', fi.p1_wire_open && this.ctrl_on, 'WARN', 'Pressure sensor wire broken', '4-20 mA loop open: firmware gets status "absent"');
      F('gas', fi.low_gas && (this.cp[0].run || this.cp[1].run), 'FAIL', 'Low refrigerant charge', `Discharge ${Math.max(this.T[4], this.T[5]).toFixed(0)} °C, cooling at about 30 %`, 'Leak test and recharge');
      F('milk_slow', this.fill_t !== null && this.milk_cooled_t === null && t - this.fill_t > 3.5 * 3600 && this.T[1] > 4, 'WARN', 'Milk not at 4 °C within 3.5 h', `Milk ${this.T[1].toFixed(1)} °C after ${((t - this.fill_t) / 3600).toFixed(1)} h`, 'Check compressor capacity, ice bank charge and agitation');
      F('k1_ac3', c.v('compressor', 'RLA') > c.v('K1', 'I_AC3'), 'FAIL', 'K1/K2 contactor too small', `Compressor RLA ${c.v('compressor', 'RLA')} A > AC-3 ${c.v('K1', 'I_AC3')} A`);
    }
    setpoints() {
      if (!this.emu) return {};
      const e = this.emu, a = e.sysAddr(), f = o => Math.round(e.rdf(a + o) * 10) / 10, o = {};
      const g = (n, fb) => f(e.so('sys.' + n, fb));
      for (let i = 1; i <= 5; i++) { o['SP' + i] = g(`SP[${i}]`, OFF.SP + 4 * i); o['DP' + i] = g(`DP[${i}]`, OFF.DP + 4 * i); }
      for (const k of ['DCVal1', 'DCVal2', 'TM1', 'TM2', 'DT2', 'DT3', 'DT4', 'DT5', 'DCoolMin']) o[k] = g(k, OFF[k]);
      return o;
    }
    activeFaults() { return Object.values(this.faults).sort((a, b) => (b.active - a.active) || ((SEV[a.sev] ?? 3) - (SEV[b.sev] ?? 3))); }
    pressButton(b, ms = 300) { this.btnUntil[b] = this.t + ms / 1000; this.ev(`UI button B${b} pressed${ms > 1000 ? ' (hold ' + (ms / 1000).toFixed(1) + ' s)' : ''}`); }
    uiState() {
      const u = this.uiEmu; if (!u) return null;
      return { text: u.text(), raw: u.lines(), cgram: Array.from(u.cgram), disp: u.dispOn, leds: u.leds, q: u.queries, qerr: u.qerr, page: u.u8('current_display_state'), halted: u.halted };
    }
    resetBreakers() { this.q1.tripped = this.q2.tripped = this.mcb5.tripped = false; this.q2.heat = 0; this.cp.forEach(C => C.ol_until = 0); this.ev('Breakers / overload reset by user'); }
  }
  const api = { Sim, SCEN, ISSUE, RELAY_LOAD, DI_NAME, T_NAME, P_NAME, FAULT_INJ, UI_ISSUE_TEXT, OFF, PANEL: 'bmc' };
  if (typeof module !== 'undefined') module.exports = api; else G.Plant = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
