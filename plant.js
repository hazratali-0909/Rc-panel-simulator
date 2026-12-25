/* plant.js - electrical + thermal model and fault rules around the real firmware (port of plant.py). */
(function (G) {
  'use strict';
  const FwEmu = (typeof module !== 'undefined') ? require('./fwemu.js') : G.FwEmu;
  const UiMod = (typeof module !== 'undefined') ? require('./uiemu.js') : G.UiEmuMod;
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;
  /* LiFePO4 open-circuit voltage per cell vs state of charge (typical), × 24 cells = 76.8 V pack */
  const LFP_T = [[0, 2.50], [5, 3.00], [10, 3.15], [20, 3.22], [30, 3.25], [40, 3.27], [50, 3.29], [60, 3.30], [70, 3.31], [80, 3.33], [90, 3.35], [95, 3.38], [100, 3.45]];
  const LFP = {
    ocv(soc) { soc = Math.max(0, Math.min(100, soc)); for (let i = 1; i < LFP_T.length; i++) if (soc <= LFP_T[i][0]) { const [a, va] = LFP_T[i - 1], [b, vb] = LFP_T[i]; return 24 * (va + (vb - va) * (soc - a) / (b - a)); } return 24 * 3.45; },
    soc(v) { const c = v / 24; if (c <= LFP_T[0][1]) return 0; for (let i = 1; i < LFP_T.length; i++) if (c <= LFP_T[i][1]) { const [a, va] = LFP_T[i - 1], [b, vb] = LFP_T[i]; return a + (b - a) * (c - va) / (vb - va); } return 100; },
  };
  const SCEN = { 0: 'Standby', 1: 'Charging', 2: 'Thermal cooling', 3: 'D_Cooling', 4: 'Defrost', 5: 'Manual', 255: 'Stopped (issue)' };
  const ISSUE = { 0: 'None', 1: 'Pressure issue (DI4)', 2: 'Voltage issue (DI3)', 3: 'High temp (T5)', 4: 'Low battery (72 V)',
    5: 'T1 sensor fail / 72 V battery not detected', 6: 'T2 sensor fail', 7: 'T3 sensor fail', 8: 'T4 sensor fail', 9: 'T5 sensor fail' };
  const RELAY_LOAD = { 1: 'K1 coil → Compressor 1', 2: 'Condenser fan 1', 3: 'Evaporator fan', 4: 'R4 (spare in drawing)', 5: 'SV5', 6: 'SV6', 7: 'SV7', 8: 'SV8', 9: 'Chg relay (CO)' };
  const DI_NAME = { 1: 'DI1 Mains present (K0)', 2: 'DI2 (free)', 3: 'DI3 VPRD2M voltage OK', 4: 'DI4 Pressure switch PS1', 5: 'DI5 Door switch', 6: 'DI6 (free)' };
  const T_NAME = { 1: 'T1 Room (S1)', 2: 'T2 Evaporator (S2)', 3: 'T3 Tank (S3)', 4: 'T4 Suction (S4)', 5: 'T5 Discharge (S5)' };
  const FAULT_INJ = { cond_fan_fail: 'Condenser fan failed', evap_fan_fail: 'Evaporator fan failed', comp_locked: 'Compressor locked rotor',
    k1_coil_open: 'K1 coil open circuit', k1_welded: 'K1 contacts welded', di1_chatter: 'DI1 chatter (dirty K0 contact)',
    mode_switch_float: 'UI mode switch floating', inverter_fail: 'External inverter failed', rext_short: 'External resistor shorted', rext_open: 'External resistor open / wire broken', ps1_stuck_open: 'PS1 stuck open', sv5_stuck: 'SV5 stuck closed',
    door_sw_fail: 'Door switch stuck open (DI5 reads open)', vprd_contact_fail: 'VPRD2M contact stuck open (DI3)', k0_welded: 'K0 contact welded (DI1 always "mains present")',
    hlk_fail: '12 V control supply (HLK-40M12) failed', rs485_fail: 'RS485 link UI ↔ main board broken', p1_wire_open: 'Pressure sensor 1 wire broken (4-20 mA)',
    p2_wire_open: 'Pressure sensor 2 wire broken (4-20 mA)', t1_noise: 'T1 cable noise (reading jumps ±3 °C)', run_cap_fail: 'Compressor run capacitor failed',
    low_gas: 'Refrigerant leak (low gas charge)', batt_aged: 'Li battery aged (3× internal resistance)', r1_relay_welded: 'Board relay R1 contact welded' };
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

  class Sim {
    constructor(image, comp, seed, uiImage) { this.image = image; this.comp = comp; this.seed = seed || 12345; this.uiImage = uiImage || null; this.reset(); }
    rand() { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed / 0x7fffffff; }
    v(dev, k) { return +this.comp[dev][k].v; }
    reset() {
      this.t = 0;
      this.ui = { board_sw: 1, mains_on: true, mains_V: 230, door_open: false, mode_switch: 1, power: 1, physics: true, li_V_ocv: 80.4, car_V: this.v('car_batt', 'V'), ui_on_at_boot: 1, emulate_ui: !!this.uiImage, ext72: false, ext72_k: 120, batt_sys: 72 };
      this.uiEmu = null; this.btnUntil = [0, 0, 0, 0, 0, 0];
      this.force_di = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };
      this.force_t = { 1: null, 2: null, 3: null, 4: null, 5: null };
      this.force_p = { 1: null, 2: null, 3: null };
      this.finj = {}; for (const k in FAULT_INJ) this.finj[k] = false;
      this.T = { 1: 30, 2: 30, 3: 5, 4: 30, 5: 35 }; this.P = { 1: 7, 2: 7 }; this.frost = 0;
      this.k0 = true; this.k1 = false; this.comp_run = false; this.comp_start_t = null; this.comp_stop_t = -1e9; this.comp_starts = [];
      this.comp_locked_since = null; this.comp_ol_until = 0; this.ps1_open = false; this.vprd_ok = false; this.vprd_timer = 0;
      this.inv_trip_until = 0; this.inv_over_t = 0; this.q1 = new Breaker(); this.q2 = new Breaker();
      this.ctrl_on = false; this.emu = null; this.VL = 0; this.I = {}; this.relays = Array(9).fill(false); this.prev = Array(9).fill(false);
      this.toggles = Array.from({ length: 9 }, () => []); this.issue_changes = []; this.last_issue = 0; this.last_scen = 0;
      this.fw = { issue: 0, scen: 0, curr: 0, pwr: 0, compwait: 0, sw: 1 }; this.events = []; this.faults = {}; this.hist = [];
      this.remote_id = 1000; this.next_chatter = 0; this.next_float = 0; this.boots = 0; this.src = 'none'; this.li_V = 0; this.I_batt = 0;
      this.I12 = 0; this.di = {}; this.temps = { ...this.T }; this.press = { 1: null, 2: null, 3: null }; this.relay_I = {}; this.acin_I = 0;
      this.chg_on = false; this.k1_no_pull = false; this.vprd_on_at = null; this.evn = 0; this.last_off = 1e9;
      this.ev('Simulation reset');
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
    remote(body) {
      if (!this.emu) return 'controller off';
      this.remote_id++;
      const n = this.emu.log.length;
      this.emu.remote(`{"id":${this.remote_id},"k":"${this.emu.cmdKey()}",${body}}`);
      const res = this.emu.log.slice(n).map(x => x[1]);
      const last = res.length ? res[res.length - 1] : 'no reply';
      this.ev(`Remote command ${body} → ${last}`);
      return last;
    }
    ctrlPower(on) {
      if (on && !this.ctrl_on) {
        this.emu = new FwEmu.FirmwareEmu(this.image); this.emu_t0 = this.t; this.ctrl_on = true; this.boots++; this.ui_boot_pending = true; this.evn = 0;
        this.ev('Controller powered: firmware boots' + (this.boots > 1 ? ' (again)' : ''));
        if (this.ui.emulate_ui && this.uiImage) { this.uiEmu = new (UiMod || G.UiEmuMod).UiEmu(this.uiImage); this.uiEmu.mainEmu = this.emu; this.ui_boot_pending = false; this.ev('UI board firmware boots (RC_UI, own CPU, Modbus master)'); }
      } else if (!on && this.ctrl_on) { this.ctrl_on = false; this.emu = null; this.uiEmu = null; this.ev(this.ui.board_sw === 0 && this.conv_ok ? 'Main board power switch SW1 OFF: main + UI board off, all relays off' : 'Controller lost 12 V supply: firmware stopped, all relays off', 'warn'); }
    }
    step(dt = 0.25) {
      const c = this, ui = this.ui, fi = this.finj; this.t += dt; const t = this.t;
      const mainsV = ui.mains_on && !this.q1.tripped ? ui.mains_V : 0; this.mainsV = mainsV;
      if (this.k0 && mainsV < c.v('K0', 'dropout_V')) this.k0 = false; else if (!this.k0 && mainsV >= c.v('K0', 'pickup_V')) this.k0 = true;
      const liOcv = ui.li_V_ocv, invOk = !fi.inverter_fail && t >= this.inv_trip_until;
      const bypass = c.v('inverter', 'bypass_when_mains') >= 1 && mainsV > 0;
      const Iprev = Object.values(this.I).reduce((a, b) => a + b, 0);
      let Vs, Rs, src;
      if (bypass) { Vs = mainsV; Rs = c.v('mains', 'R_source'); src = 'mains (inverter bypass)'; }
      else if (invOk && liOcv > c.v('inverter', 'V_batt_cutoff')) { Vs = c.v('inverter', 'V_out'); Rs = 0.4; src = 'inverter (72 V battery)'; }
      else { Vs = 0; Rs = 0; src = 'none'; }
      this.src = src;
      const VL = this.q2.tripped ? 0 : Math.max(0, Vs - Iprev * Rs); this.VL = VL;
      // VPRD2M
      const uv = c.v('vprd2m', 'UV_trip'), ov = c.v('vprd2m', 'OV_trip'), hy = c.v('vprd2m', 'hyst');
      let healthy = (uv + (this.vprd_ok ? 0 : hy)) <= VL && VL <= (ov - (this.vprd_ok ? 0 : hy));
      if (c.v('vprd2m', 'single_phase_mode') < 1) healthy = false;
      const vop = c.v('vprd2m', 'V_operate_min');
      if (VL < vop) { this.vprd_ok = false; this.vprd_timer = 0; this.vprd_on_at = null; this.vprd_started = false; }
      else if (this.vprd_on_at === null || this.vprd_on_at === undefined) { this.vprd_on_at = t; }
      if (VL < vop || t - this.vprd_on_at < c.v('vprd2m', 'power_on_delay')) { /* relay unpowered or in power-on delay: contact open */ }
      else if (!this.vprd_started) { this.vprd_started = true; this.vprd_ok = healthy; this.vprd_timer = 0;
        this.ev(`VPRD2M power-on delay over: ${healthy ? 'healthy, contact 15-18 closed' : 'voltage out of range, contact open'} (L bus ${VL.toFixed(0)} V)`, healthy ? 'info' : 'warn'); }
      else if (healthy !== this.vprd_ok) {
        this.vprd_timer += dt;
        const lim = healthy ? c.v('vprd2m', 'recovery_delay') : c.v('vprd2m', 'trip_delay');
        if (this.vprd_timer >= lim) { this.vprd_ok = healthy; this.vprd_timer = 0; this.ev(`VPRD2M ${healthy ? 'healthy, contact 15-18 closed' : 'TRIPPED, contact 15-18 open'} (L bus ${VL.toFixed(0)} V)`, healthy ? 'info' : 'warn'); }
      } else this.vprd_timer = 0;
      this.conv_ok = !fi.hlk_fail && VL >= c.v('ctrl_supply', 'V_in_min') && VL <= c.v('ctrl_supply', 'V_in_max') + 40;
      this.ctrlPower(this.conv_ok && this.ui.board_sw !== 0);
      if (ui.physics) this.thermal(dt);
      const di = { 1: this.k0, 2: false, 3: this.vprd_ok, 4: !this.ps1_open && !fi.ps1_stuck_open, 5: !ui.door_open, 6: false };
      if (fi.di1_chatter && this.k0) { if (t >= this.next_chatter) { this.next_chatter = t + 0.3 + this.rand() * 3.7; this.chat = !this.chat; } di[1] = !!this.chat; }
      if (fi.door_sw_fail) di[5] = false;
      if (fi.vprd_contact_fail) di[3] = false;
      if (fi.k0_welded) di[1] = true;
      for (const i in this.force_di) if (this.force_di[i] !== null) di[i] = !!this.force_di[i];
      const temps = {}; for (let i = 1; i <= 5; i++) temps[i] = this.force_t[i] !== null ? this.force_t[i] : Math.round(this.T[i] * 10) / 10;
      if (fi.t1_noise && this.force_t[1] === null) { if (t >= (this.next_noise || 0)) { this.next_noise = t + 0.5 + this.rand() * 2; this.noise = (this.rand() * 2 - 1) * 3; } temps[1] = Math.round((this.T[1] + (this.noise || 0)) * 10) / 10; }
      const press = { 1: fi.p1_wire_open ? null : this.P[1], 2: fi.p2_wire_open ? null : this.P[2], 3: null };
      for (const i in this.force_p) if (this.force_p[i] !== null) press[i] = this.force_p[i];
      let Ib = 0;
      if (src.startsWith('inverter')) Ib = VL * Iprev / Math.max(1, c.v('inverter', 'efficiency') * liOcv);
      const Rb = fi.batt_aged ? Math.max(0.24, 3 * c.v('li_batt', 'R_internal')) : c.v('li_batt', 'R_internal');
      let liV = Math.max(0, liOcv - Ib * Rb), Ich = 0;
      /* 76.8 V LiFePO4 pack: state of charge, discharge on the inverter, charge on mains (not for the 120 V test mode) */
      if ((ui.batt_sys || 72) !== 120 && liOcv > 0) {
        const B = this.bat || (this.bat = { soc: LFP.soc(liOcv), ocv: liOcv });
        if (Math.abs(liOcv - B.ocv) > 0.001) B.soc = LFP.soc(liOcv);            // set by hand or by a test condition
        const Ah = c.v('li_batt', 'capacity_Ah') || 100;
        if (bypass && !fi.inverter_fail && B.soc < 100) Ich = (c.v('li_batt', 'charge_A') || 20) * Math.min(1, (100 - B.soc) / 5);
        B.soc = Math.max(0, Math.min(100, B.soc + (Ich - Ib) * dt / 36 / Ah));
        B.ocv = Math.round(LFP.ocv(B.soc) * 1000) / 1000; ui.li_V_ocv = B.ocv;
        if (Ich > 0) liV = Math.min(c.v('li_batt', 'V_charge') || 87.6, B.ocv + Ich * Rb);
        this.li_soc = B.soc;
      } else this.li_soc = null;
      this.li_V = liV; this.I_batt = Ib - Ich; this.di = di; this.temps = temps; this.press = press;
      this.sense = this.senseCalc(liV, ui.car_V);
      let relays;
      if (this.ctrl_on) {
        const e = this.emu, I = e.inputs;
        for (let i = 1; i <= 6; i++) I.di[i] = di[i];
        for (let i = 1; i <= 5; i++) I.temp[i] = +temps[i];
        for (const i of [1, 2, 3]) { if (press[i] === null) { I.pressure[i] = 0; I.pstat[i] = 1; } else { I.pressure[i] = +press[i]; I.pstat[i] = 0; } }
        I.dc[1] = ui.car_V; I.dc[2] = liV; I.adcPin = [0, this.sense.pin12, this.sense.pin72];
        if (this.fx && this.fx.cfg.hyst) { const f72 = c.v('dc_sense', 'fw_factor_72'), vm = this.sense.pin72 * f72, lim = e.rdf(e.sysAddr() + e.so('sys.DCVal2', 0xa4)), vf = Fix.v72(this, t, vm, lim); if (vf !== vm) { I.adcPin = [0, this.sense.pin12, vf / f72]; I.dc[2] = vf; } }
        const f72 = c.v('dc_sense', 'fw_factor_72'); if (e._f72 !== f72) { e._f72 = f72; if (f72 !== 34 && e.setFactor72(f72)) this.ev(`Firmware 72 V factor patched to ${f72} (test only, real P2C34 uses 34)`, 'warn'); else if (f72 === 34) e.setFactor72(34); }
        if (this.ui_boot_pending && t - this.emu_t0 > 1.5) { this.ui_boot_pending = false; ui.power = ui.ui_on_at_boot ? 1 : 0; this.ev('UI board boots: power ' + (ui.power ? 'ON (UI auto-start, S19)' : 'OFF')); }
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
        this.fw = { issue: e.rd8(a + e.so('sys.Issue', 0xca)), scen: e.rd8(a + e.so('sys.Scenario', 0xcb)), curr: e.rd8(a + e.so('sys.CurrScenario', 0xcc)), compwait: e.rd32(a + e.so('sys.CompWait', 0xd0)), pwr: e.rd8(e.syms.current_power_state), sw };
        relays = e.relays.slice(); if (this.fx) relays = Fix.relays(this, relays, t, [0]); if (fi.r1_relay_welded && this.r1_was_on) relays[0] = true; if (relays[0]) this.r1_was_on = true;
        for (; this.evn < e.evlog.length; this.evn++) this.ev('Firmware log: ' + e.evlog[this.evn][1]);
      } else { relays = Array(9).fill(false); if (this.fx) Fix.relays(this, relays, t, [0]); this.fw = { issue: 0, scen: 0, curr: 0, compwait: 0, pwr: 0, sw: ui.mode_switch }; }
      this.relays = relays;
      for (let i = 0; i < 9; i++) {
        if (relays[i] !== this.prev[i]) { this.toggles[i].push(t); this.ev(`R${i + 1} ${relays[i] ? 'ON ' : 'OFF'} (${RELAY_LOAD[i + 1]})`); }
        while (this.toggles[i].length && t - this.toggles[i][0] > 60) this.toggles[i].shift();
      }
      this.loads(dt, VL);
      this.prev = relays.slice();
      const Itot = Object.values(this.I).reduce((a, b) => a + b, 0);
      this.q2.step(Itot, c.v('Q2', 'In'), c.v('Q2', 'curve_mult'), dt);
      this.q1.step(bypass ? Itot : 0, c.v('Q1', 'In'), c.v('Q1', 'curve_mult'), dt);
      if (src.startsWith('inverter')) {
        const VA = VL * Itot;
        if (VA > c.v('inverter', 'P_surge')) this.invTrip(`surge ${VA.toFixed(0)} VA > ${c.v('inverter', 'P_surge')} VA`);
        else if (VA > c.v('inverter', 'P_rated')) { this.inv_over_t += dt; if (this.inv_over_t > c.v('inverter', 'surge_time')) this.invTrip(`overload ${VA.toFixed(0)} VA > ${c.v('inverter', 'P_rated')} VA for ${this.inv_over_t.toFixed(1)} s`); }
        else this.inv_over_t = 0;
      }
      this.rules(dt);
      if (!this.hist.length || t - this.hist[this.hist.length - 1].t >= 1) {
        let R = 0; for (let i = 0; i < 9; i++) if (relays[i]) R |= 1 << i;
        this.hist.push({ t: +t.toFixed(1), T1: temps[1], T2: temps[2], T3: temps[3], T4: temps[4], T5: temps[5], P1: +this.P[1].toFixed(2), P2: +this.P[2].toFixed(2),
          VL: +VL.toFixed(1), I: +Itot.toFixed(2), li: +liV.toFixed(1), scen: this.fw.scen, issue: this.fw.issue, R });
        if (this.hist.length > 7200) this.hist.shift();
      }
      if (this.fw.issue !== this.last_issue) { this.ev(`Firmware issue → ${this.fw.issue} (${ISSUE[this.fw.issue] || '?'})`, this.fw.issue ? 'warn' : 'info'); this.issue_changes.push(t); this.last_issue = this.fw.issue; }
      while (this.issue_changes.length && t - this.issue_changes[0] > 600) this.issue_changes.shift();
      if (this.fw.scen !== this.last_scen) { this.ev(`Firmware scenario → ${SCEN[this.fw.scen] ?? this.fw.scen}`); this.last_scen = this.fw.scen; }
    }
    invTrip(why) {
      this.inv_trip_until = this.t + 10; this.inv_over_t = 0;
      this.ev(`Inverter shut down: ${why}. Restarts in 10 s`, 'fail');
      this.fault('inv_trip', true, 'FAIL', 'Inverter overload trip', why, 'Inverter surge rating must cover compressor LRA × 230 V plus running loads, or add a soft starter');
    }
    condOk() { const fan = this.relays[1] && !this.finj.cond_fan_fail && this.VL > 0; const tank = this.relays[5] && this.T[3] < this.T[1] - 2; return fan || tank; }
    loads(dt, VL) {
      const c = this, fi = this.finj, t = this.t, R = this.relays, I = {}, Vn = 230;
      const jon = R.map((r, i) => r && !this.prev[i]);
      const coilOk = !fi.k1_coil_open;
      if (R[0] && coilOk && VL > 0) I['R1 K1 coil'] = ((jon[0] || !this.k1) ? c.v('K1', 'coil_VA_inrush') : c.v('K1', 'coil_VA_hold')) / Math.max(VL, 1);
      if (fi.k1_welded && this.k1) { /* stays closed */ }
      else if (this.k1 && (!R[0] || !coilOk || VL < c.v('K1', 'dropout_V'))) {
        this.k1 = false;
        if (R[0] && VL > 0 && VL < c.v('K1', 'dropout_V')) this.ev(`K1 dropped out: coil voltage ${VL.toFixed(0)} V < dropout ${c.v('K1', 'dropout_V')} V`, 'warn');
      } else if (!this.k1 && R[0] && coilOk && VL >= c.v('K1', 'pickup_V')) this.k1 = true;
      this.k1_no_pull = R[0] && !this.k1;
      let cI = 0;
      if (this.k1 && VL > 0 && t >= this.comp_ol_until) {
        if (!this.comp_run && this.comp_start_t === null) {
          this.comp_start_t = t; const off = t - this.comp_stop_t; this.comp_starts.push(t);
          this.ev(`Compressor start (${off > 1e8 ? 'first start' : 'was off ' + off.toFixed(0) + ' s'}, L bus ${VL.toFixed(0)} V)`);
          this.last_off = off; this.start_dp = this.P[1] - this.P[2];
        }
        const starting = this.comp_start_t !== null && !this.comp_run;
        const vmin = c.v('compressor', 'V_min_start') + (fi.run_cap_fail ? 15 : 0);
        const stall = fi.comp_locked || VL < vmin || (starting && this.start_dp > c.v('plant', 'start_dp_max'));
        if (starting) {
          cI = c.v('compressor', 'LRA') * VL / Vn;
          if (!stall && t - this.comp_start_t >= c.v('compressor', 'start_time')) { this.comp_run = true; this.comp_locked_since = null; }
          else if (stall) {
            if (this.comp_locked_since === null) {
              this.comp_locked_since = t;
              this.stall_why = fi.comp_locked ? 'locked rotor (injected)' : VL < vmin ? `low voltage ${VL.toFixed(0)} V < ${vmin} V${fi.run_cap_fail ? ' (weak start, run capacitor failed)' : ''}` : `high/low pressure not equalised (${this.start_dp.toFixed(1)} bar)`;
              this.ev(`Compressor cannot start: ${this.stall_why}. Drawing LRA`, 'fail');
            }
            if (t - this.comp_locked_since >= c.v('compressor', 'overload_trip_s')) {
              this.comp_ol_until = t + 120; this.ev('Compressor internal overload tripped (cools down 120 s)', 'fail');
              this.fault('comp_ol', true, 'FAIL', 'Compressor overload trip', `Locked rotor for ${c.v('compressor', 'overload_trip_s')} s: ${this.stall_why}`, 'Check supply voltage at start, pressure equalisation time (min off time) and compressor');
              this.comp_start_t = null;
            }
          }
        } else {
          cI = c.v('compressor', 'RLA') * Math.sqrt(Vn / Math.max(VL, 1)); if (!this.condOk()) cI *= 1.25; if (fi.run_cap_fail) cI *= 1.4; if (fi.low_gas) cI *= 0.8;
          this.hot_run = fi.run_cap_fail ? (this.hot_run || 0) + dt : 0;
          if (this.hot_run > 300) { this.hot_run = 0; this.comp_ol_until = t + 180; this.comp_run = false; this.comp_start_t = null; this.comp_stop_t = t;
            this.ev('Compressor internal overload tripped: running current too high (run capacitor failed), cools down 180 s', 'fail');
            this.fault('comp_ol_run', true, 'FAIL', 'Compressor overload trip while running', 'Run capacitor failed: running current 1.4× RLA, motor overheats in about 5 min', 'Replace the 40 µF run capacitor; check it with a capacitance meter'); cI = 0; }
        }
      } else {
        if (this.comp_run || this.comp_start_t !== null) { if (this.comp_run) this.ev('Compressor stopped'); this.comp_stop_t = t; }
        this.comp_run = false; this.comp_start_t = null;
      }
      if (cI) I['Compressor (K1 contacts)'] = cI;
      const ac = (name, idx, Irun, mult, failed) => { if (R[idx] && VL > 0) I[name] = Irun * ((jon[idx] || failed) ? mult : 1) * VL / Vn; };
      ac('R2 Condenser fan', 1, c.v('cond_fan', 'I_run'), c.v('cond_fan', 'inrush_mult'), fi.cond_fan_fail);
      ac('R3 Evaporator fan', 2, c.v('evap_fan', 'I_run'), c.v('evap_fan', 'inrush_mult'), fi.evap_fan_fail);
      if (c.v('r4_load', 'I_run') > 0) ac('R4 load', 3, c.v('r4_load', 'I_run'), c.v('r4_load', 'inrush_mult'), false);
      [['SV5', 4], ['SV6', 5], ['SV7', 6], ['SV8', 7]].forEach(([k, idx]) => { if (R[idx] && VL > 0) I[`R${idx + 1} ${k} coil`] = (jon[idx] ? c.v('sv', 'VA_inrush') : c.v('sv', 'VA_hold')) / Math.max(VL, 1); });
      this.chg_on = !!(R[8] && VL > 0 && c.v('board_relay', 'co_in_fed') >= 1);
      if (this.chg_on) I['R9 Chg relay'] = c.v('chg_relay', 'I_run');
      const nc = R.filter(Boolean).length;
      this.I12 = c.v('ctrl_supply', 'I_board') + nc * c.v('ctrl_supply', 'I_relay_coil') + 0.04;
      if (this.ctrl_on && VL > 0) I['Control supply (12 V)'] = 12.5 * this.I12 / c.v('ctrl_supply', 'efficiency') / VL;
      this.I = I;
      this.relay_I = {}; for (let i = 1; i <= 9; i++) this.relay_I[i] = Object.entries(I).filter(([k]) => k.startsWith(`R${i} `)).reduce((a, [, v]) => a + v, 0);
      this.acin_I = Object.values(this.relay_I).reduce((a, b) => a + b, 0);
    }
    thermal(dt) {
      const p = k => this.v('plant', k), R = this.relays, fi = this.finj, T = this.T, P = this.P, Tamb = p('T_ambient'), run = this.comp_run;
      const evapFan = R[2] && !fi.evap_fan_fail && this.VL > 0, sv5 = R[4] && !fi.sv5_stuck;
      const direct = run && sv5 && R[7] && !R[5], charge = run && sv5 && R[6], thermal = R[5] && R[2] && !R[3], defrost = R[3] || (R[5] && R[7] && !R[2]);
      const m = dt / 60;
      T[1] += (Tamb - T[1]) / (p('room_tau_h') * 3600) * dt;
      if (this.ui.door_open && T[1] < Tamb) T[1] += p('door_heat_rate') * m;
      if (direct && evapFan) T[1] -= p('room_cool_rate') * m * (fi.low_gas ? 0.25 : 1) * Math.max(0.2, 1 - this.frost * 0.5) * (this.condOk() ? 1 : 0.4);
      if (thermal && evapFan && T[3] < T[1]) { T[1] -= p('room_cool_rate') * 0.7 * m; T[3] += p('tank_use_rate') * m; }
      if (charge) T[3] -= p('tank_charge_rate') * m * (this.condOk() ? 1 : 0.3) * (fi.low_gas ? 0.25 : 1);
      T[3] += (Tamb - T[3]) / (12 * 3600) * dt; T[3] = Math.max(T[3], -35);
      let target;
      if (defrost) { target = 25; this.frost = Math.max(0, this.frost - dt / 600); }
      else if (direct) { target = T[1] - 10 - 10 * this.frost - (evapFan ? 0 : 15); this.frost = Math.min(1.5, this.frost + p('evap_frost_per_h') * dt / 3600 * (evapFan ? 1 : 2)); }
      else target = T[1];
      if (fi.low_gas && direct) target = T[1] - 3;
      T[2] += (target - T[2]) * Math.min(1, dt / 120);
      T[4] += ((run ? T[2] - 3 : T[1]) - T[4]) * Math.min(1, dt / 60);
      if (run) {
        const ok = this.condOk(), lg = fi.low_gas, hot = (ok ? 70 : 125) + (lg ? 30 : 0);
        T[5] += (hot - T[5]) * Math.min(1, dt / (ok ? 90 : 150));
        P[1] += ((ok ? (lg ? 10 : 15) : 28) - P[1]) * Math.min(1, dt / (ok ? 20 : 90));
        P[2] += ((lg ? 0.2 : 1.5) - P[2]) * Math.min(1, dt / 20);
      } else {
        T[5] += (Tamb - T[5]) * Math.min(1, dt / 900);
        const eq = 6 + (Tamb - 20) * 0.15;
        P[1] += (eq - P[1]) * Math.min(1, dt / 60); P[2] += (eq - P[2]) * Math.min(1, dt / 60);
      }
      if (!this.ps1_open && P[1] >= p('HP_cutout_bar')) { this.ps1_open = true; this.ev(`PS1 opened: high pressure ${P[1].toFixed(1)} bar >= ${p('HP_cutout_bar')} bar`, 'warn'); }
      else if (this.ps1_open && P[1] <= p('HP_reset_bar')) { this.ps1_open = false; this.ev(`PS1 closed again (${P[1].toFixed(1)} bar)`); }
    }
    compat() { // inverter vs compressor, from the component values only (does not need a mains failure to show)
      const c = this, V = c.v('inverter', 'V_out') || 220;
      const other = (c.v('cond_fan', 'I_run') || 0) + (c.v('evap_fan', 'I_run') || 0) + 2 * (c.v('sv', 'VA_hold') || 22) / 230 + 0.1;
      const LRA = c.v('compressor', 'LRA'), RLA = c.v('compressor', 'RLA'), Imax = c.v('compressor', 'I_max_oper') || RLA;
      const needVA = (LRA + other) * V, surgeVA = c.v('inverter', 'P_surge'), ratedA = c.v('inverter', 'I_out') || c.v('inverter', 'P_rated') / V;
      const runA = RLA + other, runMaxA = Imax + other, tNeed = Math.max(0.5, c.v('compressor', 'start_time') || 0.5), tGive = c.v('inverter', 'surge_time');
      const okStart = needVA <= surgeVA && tGive >= tNeed, okRun = runMaxA <= ratedA;
      return { V, other, needVA, surgeVA, tNeed, tGive, runA, runMaxA, ratedA, okStart, okRun, margin: (surgeVA / needVA - 1) * 100,
        start: `Compressor start needs ${(needVA / 1000).toFixed(1)} kVA (LRA ${LRA} A + other loads ${other.toFixed(1)} A at ${V} V) for ≥ ${tNeed.toFixed(1)} s; inverter gives ${(surgeVA / 1000).toFixed(1)} kVA for ${tGive} s`,
        run: `Running: ${runA.toFixed(1)} A normal, up to ${runMaxA.toFixed(1)} A (compressor max ${Imax} A); inverter rated ${ratedA.toFixed(1)} A` };
    }
    rules() {
      const c = this, t = this.t, R = this.relays, F = this.fault.bind(this), imax = c.v('board_relay', 'I_contact_max');
      for (let i = 1; i <= 9; i++) { const Ii = this.relay_I[i] || 0; F('relay_I_' + i, Ii > imax, 'FAIL', `R${i} contact overload`, `${Ii.toFixed(1)} A through R${i} (${RELAY_LOAD[i]}) > ${imax} A rating of HF46F/12-HS1`, 'Drive this load through an external contactor/relay'); }
      { const k = this.compat(); this.cmp = k;
        F('inv_compat', !k.okStart, 'FAIL', 'Inverter not compatible with this compressor (start)', k.start + ' → inverter trips on every compressor start on battery', 'Bigger surge inverter (≥ ' + (k.needVA / 1000).toFixed(1) + ' kVA for ≥ 1 s) or soft starter on the compressor');
        F('inv_compat_run', !k.okRun, 'WARN', 'Inverter too small for compressor running current', k.run, 'Inverter with higher continuous current'); }
      F('q1_small', this.mainsV > 0 && c.v('inverter', 'I_in') > 1.13 * c.v('Q1', 'In'), 'WARN', 'Q1 smaller than inverter input (W10)', `Inverter input rating ${c.v('inverter', 'I_in')} A (load pass-through + battery charging) > ${(1.13 * c.v('Q1', 'In')).toFixed(1)} A (1.13 × Q1 ${c.v('Q1', 'In')} A, IEC 60898 no-trip current): Q1 can trip when the battery charges while the compressor runs`, 'Check inverter charger current setting, or size Q1 / mains cable for the inverter input rating');
      F('acin_unfused', this.acin_I > 0 && c.v('board_relay', 'ac_in_fused') < 1, 'WARN', 'Controller AC IN not fused (W2)', `${this.acin_I.toFixed(2)} A flows through board relays and PCB tracks; only Q2 ${c.v('Q2', 'In')} A protects them`, 'Add a 4-6 A fuse or MCB in the AC IN line');
      while (this.comp_starts.length && t - this.comp_starts[0] > 3600) this.comp_starts.shift();
      const off = this.last_off, recent = this.comp_starts.length && t - this.comp_starts[this.comp_starts.length - 1] < 5;
      F('short_cycle', !!(recent && off < c.v('compressor', 'min_off_time')), 'FAIL', 'Compressor short-cycle', `Restarted after only ${off.toFixed(0)} s off (needs >= ${c.v('compressor', 'min_off_time')} s). Firmware waits only TM1 after a mode change, not after every stop`, 'Firmware: enforce a minimum compressor off-time (e.g. 180 s) across all scenarios');
      F('starts_hour', this.comp_starts.length > c.v('compressor', 'max_starts_hour'), 'WARN', 'Too many compressor starts', `${this.comp_starts.length} starts in the last hour (max ${c.v('compressor', 'max_starts_hour')})`);
      F('k1_no_pull', this.k1_no_pull && this.VL > 0, 'FAIL', 'K1 commanded but not closed', `R1 is ON but K1 does not pull in (${this.finj.k1_coil_open ? 'coil open' : `coil voltage ${this.VL.toFixed(0)} V < pickup ${c.v('K1', 'pickup_V')} V`})`, 'Check K1 coil, R1 output and supply voltage');
      F('k1_welded', this.finj.k1_welded && this.k1 && !R[0], 'FAIL', 'Compressor runs with R1 OFF', 'K1 contacts welded: firmware cannot stop the compressor (issue / door / power OFF ignored)', 'Replace K1; consider a K1 auxiliary contact into a free DI for feedback');
      F('no_cond', this.comp_run && !this.condOk() && R[1], 'FAIL', 'Compressor running without condenser airflow', `Condenser fan R2 ON but fan failed: discharge ${this.T[5].toFixed(0)} °C, high side ${this.P[1].toFixed(1)} bar rising`);
      F('hp', this.ps1_open, 'WARN', 'High pressure switch PS1 open', `High side ${this.P[1].toFixed(1)} bar >= cut-out. Firmware stops after 5 s (issue 1)`);
      F('evap_fan', this.comp_run && R[2] && this.finj.evap_fan_fail, 'WARN', 'Evaporator fan failed', `Evaporator icing (frost ${this.frost.toFixed(2)}), T2 ${this.T[2].toFixed(0)} °C, room cools slowly`);
      const fi = this.finj, ui = this.ui;
      F('fi_door', fi.door_sw_fail && !ui.door_open, 'FAIL', 'Door switch reads OPEN but door is closed', 'DI5 open: firmware treats the door as open, so cooling does not start / stops', 'Check door switch, magnet alignment and DI5 wiring');
      F('fi_vprd', fi.vprd_contact_fail && this.VL > 0, 'FAIL', 'DI3 open with healthy voltage', `L bus ${this.VL.toFixed(0)} V is fine but VPRD2M contact 15-18 stays open → firmware voltage issue (2), nothing runs`, 'Check VPRD2M relay output and DI3 wiring');
      F('fi_k0', fi.k0_welded && this.mainsV <= 0, 'FAIL', 'DI1 says "mains present" during a mains failure', 'K0 contact welded: firmware does not switch to the battery mode (Thermal cooling); it keeps running the mains scenario on the inverter', 'Replace K0; use an auxiliary contact (W3)');
      F('fi_hlk', fi.hlk_fail, 'FAIL', '12 V control supply failed', 'HLK-40M12 has no output: controller and UI board are off, all relays off although the L bus is live', 'Replace the 12 V supply; consider a supply alarm');
      F('fi_rs485', fi.rs485_fail && !!this.uiEmu, 'WARN', 'RS485 link UI ↔ main board broken', `UI board gets no answers (${this.uiEmu ? this.uiEmu.qerr : 0} errors): UI buttons and SW6 no longer reach the main board; main board keeps the last values`, 'Check DB9 cable A/B, 5 V and GND; R702 termination (S7)');
      F('fi_p1', fi.p1_wire_open && this.ctrl_on, 'WARN', 'Pressure sensor 1 wire broken', '4-20 mA loop open: firmware gets pressure status "absent" for sensor 1; high-side pressure not monitored', 'Check sensor cable and V+ 12 V at the sensor');
      F('fi_p2', fi.p2_wire_open && this.ctrl_on, 'WARN', 'Pressure sensor 2 wire broken', '4-20 mA loop open: firmware gets pressure status "absent" for sensor 2; low-side pressure not monitored', 'Check sensor cable and V+ 12 V at the sensor');
      F('fi_t1noise', fi.t1_noise && this.ctrl_on, 'WARN', 'T1 reading noisy', 'Room temperature jumps up to ±3 °C: thermostat can switch the compressor on/off too often near the setpoint', 'Shielded sensor cable away from 230 V wires; RC filter on the input (O1)');
      F('fi_runcap', fi.run_cap_fail && this.comp_run, 'FAIL', 'Compressor running current too high', `Run capacitor failed: compressor draws ${(this.I['Compressor (K1 contacts)'] || 0).toFixed(1)} A (1.4× RLA) and needs ${c.v('compressor', 'V_min_start') + 15} V to start`, 'Replace the 40 µF run capacitor');
      F('fi_gas', fi.low_gas && this.comp_run, 'FAIL', 'Low refrigerant charge', `Suction ${this.P[2].toFixed(1)} bar, discharge ${this.T[5].toFixed(0)} °C, room/tank cool at about 25 % of normal speed`, 'Leak test and recharge; firmware has no low-pressure alarm on sensor 2');
      F('fi_batt', fi.batt_aged && this.src.startsWith('inverter'), 'WARN', 'Battery aged: big voltage sag', `Open-circuit ${ui.li_V_ocv.toFixed(1)} V, under load ${this.li_V.toFixed(1)} V (aged: 0.24 ohm internal resistance)`, 'Check battery health / BMS; low-battery trips earlier than expected');
      F('fi_r1weld', fi.r1_relay_welded && !!this.emu && this.emu.relays && !this.emu.relays[0] && this.relays[0], 'FAIL', 'Board relay R1 stuck ON', 'Firmware switched R1 OFF but its contact is welded: K1 coil stays powered, compressor cannot be stopped', 'Replace relay R1 (HF46F); add snubber (O2) to reduce contact wear');
      F('chg_relay', R[8] && !this.chg_on && this.VL > 0, 'FAIL', 'Chg relay cannot switch (W1)', 'R9 (CO) contact is ON but CO IN has no supply in the wiring diagram, so the Chg relay coil never gets voltage', 'Link AC IN (L) to CO IN and wire the Chg relay between CO Out and N');
      F('r4_spare', R[3] && c.v('r4_load', 'I_run') <= 0, 'WARN', 'Firmware drives R4 but nothing is connected', "Defrost switches R4 ON, the wiring diagram marks R4 'spare'. If defrost needs a heater or hot-gas valve on R4, it is missing", 'Connect the defrost load to R4, or change the firmware');
      for (let i = 0; i < 9; i++) { const n = this.toggles[i].length; F('chatter_' + (i + 1), n >= 8, 'FAIL', `R${i + 1} chattering`, `R${i + 1} (${RELAY_LOAD[i + 1]}) switched ${n} times in 60 s - wears relay, contactor and valves`); }
      F('issue_cycle', this.issue_changes.length >= 6, 'WARN', 'Firmware issue keeps cycling', `Issue changed ${this.issue_changes.length} times in 10 min (e.g. battery sag around DCVal2 without hysteresis, or noisy DI)`);
      const rla = c.v('compressor', 'RLA'), ac3 = c.v('K1', 'I_AC3');
      F('k1_ac3', rla > ac3, 'FAIL', 'K1 contactor too small', `Compressor RLA ${rla} A > K1 AC-3 rating ${ac3} A`, 'Use a contactor with AC-3 rating above the compressor RLA');
      F('hlk_overV', this.VL > c.v('ctrl_supply', 'V_in_max'), 'WARN', 'L bus above HLK-40M12 input range', `${this.VL.toFixed(0)} V > ${c.v('ctrl_supply', 'V_in_max')} V maximum of the 12 V supply`);
      F('ctrl_overload', this.I12 > c.v('ctrl_supply', 'I_max'), 'FAIL', '12 V control supply overloaded', `${this.I12.toFixed(2)} A > ${c.v('ctrl_supply', 'I_max')} A`);
      F('ctrl_off', !this.ctrl_on, 'WARN', this.ui.board_sw === 0 && this.conv_ok ? 'Main board switched OFF (SW1)' : 'Controller has no supply', this.ui.board_sw === 0 && this.conv_ok ? 'Board power switch SW1 is OFF: main board + UI board off, all relays off, no cooling. 12 V converter itself is OK' : (this.finj.hlk_fail ? '12 V supply failed' : `L bus ${this.VL.toFixed(0)} V < ${c.v('ctrl_supply', 'V_in_min')} V`) + `: firmware stopped, all relays off. It reboots when power returns (${this.boots} boots so far)`);
      F('q2', this.q2.tripped, 'FAIL', 'MCB Q2 tripped', this.q2.why, 'Find the overload/short, then reset Q2 (Reset MCB)');
      F('q1', this.q1.tripped, 'FAIL', 'MCB Q1 tripped', this.q1.why);
      F('vprd_mode', c.v('vprd2m', 'single_phase_mode') < 1, 'FAIL', 'VPRD2M in 3-phase mode (W4)', 'L2/L3 empty → phase failure → DI3 open → firmware voltage issue, nothing runs', 'Set VPRD2M to 1-phase 2-wire');
      F('low_V', this.VL > 0 && this.VL < c.v('vprd2m', 'UV_trip'), 'WARN', 'Low L bus voltage', `${this.VL.toFixed(0)} V: VPRD2M trips after its delay; compressor start below ${c.v('compressor', 'V_min_start')} V stalls`);
      { const lt = (this.sense && this.sense.lowTrip) || 68; F('batt_sag', this.ui.li_V_ocv >= lt && this.li_V < lt, 'WARN', 'Battery sag crosses DCVal2', `Open-circuit ${this.ui.li_V_ocv.toFixed(1)} V but ${this.li_V.toFixed(1)} V under load: below the low-battery point ${lt.toFixed(1)} V → low-battery issue, load stops, voltage recovers → restarts (cycling)`); }
      const se = this.sense || {};
      F('adc72_sat', !!se.sat, 'FAIL', '72 V sense: ADC saturated', `Battery ${this.li_V.toFixed(1)} V gives ${se.open?.toFixed(2)} V on the ADC pin (full scale ${c.v('dc_sense', 'adc_vref')} V). Firmware can show at most ${se.fwMax?.toFixed(1)} V and shows ${se.fw72?.toFixed(1)} V`, `Add an external series resistor on the 72V terminal (about ${se.rextFor134?.toFixed(0)} k for 134 V) and change the firmware factor`);
      F('adc72_scale', !!(se.ext && !se.prop && Math.abs(se.needFactor - se.fwFactor) > 0.05), 'WARN', '72 V reading wrong: firmware factor not updated', `External ${se.ext} k in series: real ${this.li_V.toFixed(1)} V, firmware reads ${se.fw72?.toFixed(1)} V (factor ${se.fwFactor} used, ${se.needFactor?.toFixed(2)} needed). Low-battery (DCVal2) and dashboard values are wrong`, `Firmware GetDCVoltage: change 34.0f to ${se.needFactor?.toFixed(2)}f (or set Components → dc_sense.fw_factor_72 to test)`);
      F('rext_open', !!se.ropen, 'FAIL', 'External resistor open: battery reads 0 V', `Series resistor or wire broken: ADC pin 0 V, firmware reads 0 V → issue 5 "battery not detected / T1 fail" (F6)`, 'Check the resistor and wiring; use a resistor rated for the voltage (see F12)');
      F('rext_short', !!se.rshort, 'WARN', 'External resistor shorted', `Battery ${this.li_V.toFixed(1)} V goes straight into 330k/10k: ADC pin ${se.open?.toFixed(2)} V${se.sat ? ' (saturated)' : ''}, clamp diode current ${se.inj?.toFixed(3)} mA (limit ${c.v('dc_sense', 'inj_max_mA')} mA). Firmware reads ${se.fw72?.toFixed(1)} V instead of about ${(this.li_V / (se.kNom || 1)).toFixed(1)} V`, 'Use 2-3 resistors in series (e.g. 2 x 113k) so one short does not remove all of it');
      F('prop_scale', !!(se.prop && !se.ropen && !se.rshort && Math.abs(se.errPct) > 1), 'WARN', `${se.sys} V scaling error > 1 %`, `Resistor ${se.extSet} k gives scale ${se.kReal?.toFixed(4)}, dashboard uses ${se.kNom?.toFixed(4)} (${se.sys}/72): reading off by ${se.errPct?.toFixed(2)} %`, `Use ${se.rIdeal?.toFixed(1)} k (nearest E96) or calibrate`);
      F('adc72_inj', (se.inj || 0) > c.v('dc_sense', 'inj_max_mA'), 'FAIL', '72 V sense pin over-current', `Protection diode current ${se.inj?.toFixed(2)} mA > ${c.v('dc_sense', 'inj_max_mA')} mA (STM32 limit)`);
      F('fw_low_batt_false', !!(se.ext && !se.prop && this.li_V >= 68 && se.fw72 < 68), 'FAIL', 'False low-battery from wrong scaling', `Battery is ${this.li_V.toFixed(1)} V (OK) but firmware reads ${se.fw72?.toFixed(1)} V < DCVal2 68 V → issue 4, everything stops`);
      F('inv_trip', t < this.inv_trip_until, 'FAIL', 'Inverter overload trip', 'Inverter restarting');
      F('sensor', this.fw.issue >= 5 && this.fw.issue <= 9, 'WARN', 'Firmware reports a sensor fault', ISSUE[this.fw.issue] || '');
      F('door_cool', this.ui.door_open && this.ui.mode_switch === 1 && this.fw.scen === 0 && this.ctrl_on, 'INFO', 'Door open: cooling held', 'Firmware does not cool while DI5 (door) is open');
    }
    setpoints() {
      if (!this.emu) return {};
      const e = this.emu, a = e.sysAddr(), f = o => Math.round(e.rdf(a + o) * 10) / 10, o = {};
      const g = (n, fb) => f(e.so('sys.' + n, fb));
      for (let i = 1; i <= 5; i++) { o['SP' + i] = g(`SP[${i}]`, 0x48 + 4 * i); o['DP' + i] = g(`DP[${i}]`, 0x60 + 4 * i); }
      o.DCVal1 = g('DCVal1', 0xa0); o.DCVal2 = g('DCVal2', 0xa4); o.TM1 = g('TM1', 0x94); o.DT2 = g('DT2', 0x84); o.DT3 = g('DT3', 0x88); o.DT4 = g('DT4', 0x8c); o.DT5 = g('DT5', 0x90);
      return o;
    }
    activeFaults() { return Object.values(this.faults).sort((a, b) => (b.active - a.active) || ((SEV[a.sev] ?? 3) - (SEV[b.sev] ?? 3))); }
    senseCalc(v72, v12) {
      const c = this, k = x => c.v('dc_sense', x), fi = this.finj || {};
      const extSet = this.ui.ext72 ? +this.ui.ext72_k : 0;
      const ropen = !!(extSet && fi.rext_open), rshort = !!(extSet && fi.rext_short);
      const ext = rshort ? 0 : extSet;
      const top = k('R903') + ext, bot = k('R904'), vref = k('adc_vref'), clamp = k('pin_clamp');
      const vin = ropen ? 0 : v72;
      const open = vin * bot / (top + bot), pin72 = Math.min(open, clamp);
      const inj = open > clamp ? ((vin - clamp) / top - clamp / bot) : 0;              // mA (kohm)
      const raw72 = Math.max(0, Math.min(4095, Math.round(Math.min(pin72, vref) / vref * 4095)));
      const fw72 = raw72 * vref / 4095 * k('fw_factor_72');
      const pin12 = v12 * k('R902') / (k('R901') + k('R902'));
      const vmaxRead = vref * (top + bot) / bot, fwMax = vref * k('fw_factor_72');
      const needFactor = (top + bot) / bot;
      const rextFor = vmax => Math.max(0, vmax * bot / (vref * 0.9) - k('R903') - bot);   // keep pin at 90 % of full scale
      // proportional mode (e.g. 120 V battery read on the 72 V scale): firmware keeps factor 34, server multiplies by sys/72
      const sys = +this.ui.batt_sys || 72, prop = sys !== 72 && !!this.ui.ext72;
      const kReal = (k('R903') + k('R904') + extSet) / (k('R903') + k('R904'));   // true scale with the fitted resistor
      const kNom = sys / 72;                                                          // scale the server/dashboard would use
      const rIdeal = (k('R903') + k('R904')) * (kNom - 1);
      const scaleOk = Math.abs(needFactor - k('fw_factor_72')) <= 0.05;
      const actualFromFw = prop ? fw72 * kNom : fw72;
      const dcv2 = this.setpoints ? this.setpoints().DCVal2 : null;
      const lowTrip = dcv2 != null ? (prop ? dcv2 * kReal : dcv2 * needFactor / k('fw_factor_72')) : null;
      const I_mA = vin / (top + bot), P_mW = vin * I_mA;
      const zsrc = (top * bot) / (top + bot);
      return { ext, extSet, ropen, rshort, top, bot, pin72, open, inj: Math.max(0, inj), raw72, fw72, pin12, vmaxRead, fwMax, needFactor, rextFor134: rextFor(134),
        sat: open >= vref, fwFactor: k('fw_factor_72'), sys, prop, kReal, kNom, rIdeal, scaleOk, actualFromFw, lowTrip, I_mA, P_mW, zsrc,
        errPct: v72 > 1 ? (actualFromFw - v72) / v72 * 100 : 0 };
    }
    pressButton(b, ms = 300) { this.btnUntil[b] = this.t + ms / 1000; this.ev(`UI button B${b} pressed${ms > 1000 ? ' (hold ' + (ms / 1000).toFixed(1) + ' s)' : ''}`); }
    uiState() {
      const u = this.uiEmu; if (!u) return null;
      return { text: u.text(), raw: u.lines(), cgram: Array.from(u.cgram), disp: u.dispOn, leds: u.leds, q: u.queries, qerr: u.qerr, page: u.u8('current_display_state'), halted: u.halted };
    }
    resetBreakers() { this.q1.tripped = this.q2.tripped = false; this.q1.heat = this.q2.heat = 0; this.comp_ol_until = 0; this.ev('Breakers / overload reset by user'); }
  }
  const api = { Sim, SCEN, ISSUE, RELAY_LOAD, DI_NAME, T_NAME, FAULT_INJ };
  if (typeof module !== 'undefined') module.exports = api; else G.Plant = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
