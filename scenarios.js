/* scenarios.js - scripted conditions for the fault report (port of scenarios.py). */
(function (G) {
  'use strict';
  const P = (typeof module !== 'undefined') ? require('./plant.js') : G.Plant;
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;
  const set = kw => s => { for (const k in kw) { if (k in s.ui) s.ui[k] = kw[k]; else if (k in s.finj) s.finj[k] = kw[k]; } };
  const ft = (i, v) => s => { s.force_t[i] = v; };
  const rem = b => s => s.remote(b);
  const comp = (d, k, v) => s => { s.comp[d][k].v = v; };
  const SCENARIOS = [
    ['cool_mains', 'Normal cooling, mains present (baseline)', [], [], 1200],
    ['charge_mains', 'Normal charging, mains present (baseline)', [set({ mode_switch: 0 })], [], 1200],
    ['mains_fail_cooling', 'Mains fails during D_Cooling, inverter takes over', [], [[400, set({ mains_on: false }), 'mains OFF']], 1100],
    ['mains_return', 'Mains returns during thermal cooling', [set({ mains_on: false })], [[500, set({ mains_on: true }), 'mains back']], 1000],
    ['low_mains_185', 'Low mains voltage 185 V during cooling', [], [[300, set({ mains_V: 185 }), 'mains 185 V']], 900],
    ['mains_200', 'Weak mains 200 V (compressor start margin)', [set({ mains_V: 200 })], [], 900],
    ['cond_fan_fail', 'Condenser fan fails while charging', [set({ mode_switch: 0 })], [[300, set({ cond_fan_fail: true }), 'cond fan fails']], 1500],
    ['evap_fan_fail', 'Evaporator fan fails in D_Cooling', [], [[200, set({ evap_fan_fail: true }), 'evap fan fails']], 2400],
    ['door_open', 'Door left open 5 min during cooling', [], [[300, set({ door_open: true }), 'door opened'], [600, set({ door_open: false }), 'door closed']], 1000],
    ['di1_chatter', 'DI1 chatters (K0 power contact used as signal, W3) while charging', [set({ mode_switch: 0 })], [[200, set({ di1_chatter: true }), 'DI1 starts chattering']], 900],
    ['switch_float', 'UI cooling/charging switch broken (floating)', [], [[200, set({ mode_switch_float: true }), 'switch floats']], 1200],
    ['batt_near_68', 'On inverter, 72 V battery at 69 V (sags under compressor load)', [set({ mains_on: false, li_V_ocv: 69 })], [], 1200],
    ['batt_low_66', 'On inverter, 72 V battery at 66 V', [set({ mains_on: false, li_V_ocv: 66 })], [], 600],
    ['t1_fail', 'Room sensor T1 fails during cooling', [], [[300, ft(1, -999), 'T1 open']], 1500],
    ['t5_fail', 'Discharge sensor T5 fails during charging', [set({ mode_switch: 0 })], [[300, ft(5, -999), 'T5 open']], 1800],
    ['t2_fail', 'Evaporator sensor T2 fails during cooling', [], [[300, ft(2, -999), 'T2 open']], 1200],
    ['k1_coil_open', 'K1 contactor coil open', [set({ k1_coil_open: true })], [], 600],
    ['k1_welded', 'K1 contacts welded, then door opens and power OFF', [], [[250, set({ k1_welded: true }), 'K1 welds'], [300, set({ door_open: true }), 'door opened'], [400, set({ power: 0 }), 'UI power OFF']], 600],
    ['vprd_3phase', 'VPRD2M left in 3-phase mode (W4)', [comp('vprd2m', 'single_phase_mode', 0)], [], 300],
    ['power_cut_off', 'Unit OFF on UI, then 10 s power cut (S19)', [set({ power: 0 })], [[200, set({ mains_on: false, inverter_fail: true }), 'power cut'], [210, set({ mains_on: true, inverter_fail: false }), 'power back']], 500],
    ['remote_defrost', 'Remote command: defrost for 5 min, then auto', [], [[300, rem('"c":"mode","v":"defrost","for":300'), 'remote defrost']], 1000],
    ['manual_all_on', 'Remote manual mode: all relays ON', [], [[200, rem('"c":"mode","v":"manual"'), 'manual mode'], [210, rem('"c":"relay","r":"111111111"'), 'all relays ON']], 500],
    ['door_sw_fail', 'Door switch fails (stuck open) during cooling', [], [[300, set({ door_sw_fail: true }), 'door switch fails']], 700],
    ['vprd_contact', 'VPRD2M output contact fails open', [], [[300, set({ vprd_contact_fail: true }), 'VPRD2M contact fails']], 700],
    ['k0_welded', 'K0 contact welded, then mains fails during D_Cooling', [set({ k0_welded: true })], [[400, set({ mains_on: false }), 'mains OFF']], 1000],
    ['hlk_fail', '12 V control supply fails during cooling', [], [[300, set({ hlk_fail: true }), '12 V supply fails']], 600],
    ['p1_wire', 'Pressure sensor 1 wire breaks during cooling', [], [[300, set({ p1_wire_open: true }), 'P1 wire broken']], 700],
    ['t1_noise', 'T1 sensor cable noise during cooling', [], [[200, set({ t1_noise: true }), 'T1 noise starts']], 1800],
    ['run_cap', 'Compressor run capacitor fails during cooling', [], [[200, set({ run_cap_fail: true }), 'run capacitor fails']], 1500],
    ['low_gas', 'Refrigerant leak during cooling', [], [[200, set({ low_gas: true }), 'gas leak']], 1800],
    ['batt_aged', 'On inverter, aged battery at 74 V', [set({ mains_on: false, li_V_ocv: 74, batt_aged: true })], [], 900],
    ['r1_weld', 'Board relay R1 welds, then door opens and power OFF', [], [[250, set({ r1_relay_welded: true }), 'R1 welds'], [300, set({ door_open: true }), 'door opened'], [400, set({ power: 0 }), 'UI power OFF']], 600],
  ];
  /* incremental runner: call .advance(seconds) until .done */
  class ScenarioRun {
    constructor(image, compData, sc, opts) {
      [this.id, this.desc, this.setup, this.actions, this.dur] = sc;
      this.s = new P.Sim(image, JSON.parse(JSON.stringify(compData)));
      this.s.ui.emulate_ui = false;
      if (opts && opts.fixes && Fix.any(opts.fixes)) this.s.fx = Fix.make(opts.fixes);
      for (const f of this.setup) f(this.s);
      this.acts = this.actions.slice().sort((a, b) => a[0] - b[0]); this.marks = [];
      this.st = { VL_min: 1e9, I_max: 0, T5_max: -1e9, P1_max: 0, T1_min: 1e9 };
      this.scen = []; this.iss = []; this.done = false;
    }
    advance(sec, dt = 0.25) {
      const s = this.s, end = Math.min(this.dur, s.t + sec);
      while (s.t < end) {
        while (this.acts.length && s.t >= this.acts[0][0]) { const [, fn, lbl] = this.acts.shift(); fn(s); this.marks.push([Math.round(s.t), lbl]); }
        s.step(dt);
        if (s.t > 30) this.st.VL_min = Math.min(this.st.VL_min, s.VL);
        this.st.I_max = Math.max(this.st.I_max, Object.values(s.I).reduce((a, b) => a + b, 0));
        this.st.T5_max = Math.max(this.st.T5_max, s.T[5]); this.st.P1_max = Math.max(this.st.P1_max, s.P[1]); this.st.T1_min = Math.min(this.st.T1_min, s.T[1]);
        if (!this.scen.length || this.scen[this.scen.length - 1][1] !== s.fw.scen) this.scen.push([Math.round(s.t), s.fw.scen]);
        if (!this.iss.length || this.iss[this.iss.length - 1][1] !== s.fw.issue) this.iss.push([Math.round(s.t), s.fw.issue]);
      }
      if (s.t >= this.dur) this.done = true;
      return s.t / this.dur;
    }
    result() {
      const s = this.s, r1 = x => Math.round(x * 10) / 10;
      return {
        id: this.id, desc: this.desc, duration: this.dur, actions: this.marks,
        scenarios: this.scen.slice(0, 40).map(([t, v]) => [t, P.SCEN[v] ?? v]),
        issues: this.iss.slice(0, 40).map(([t, v]) => [t, `${v} ${P.ISSUE[v] || ''}`]),
        faults: s.activeFaults().filter(f => f.sev).sort((a, b) => (({ FAIL: 0, WARN: 1, INFO: 2 })[a.sev] - ({ FAIL: 0, WARN: 1, INFO: 2 })[b.sev]) || a.first - b.first)
          .map(f => ({ sev: f.sev, title: f.title, detail: f.detail, fix: f.fix, first: f.first, count: f.count })),
        stats: { VL_min: r1(this.st.VL_min), I_max: r1(this.st.I_max), T5_max: r1(this.st.T5_max), P1_max: r1(this.st.P1_max), T1_end: r1(s.T[1]),
          comp_starts: s.compStarts || 0, ctrl_boots: s.boots, issue_changes: Math.max(0, this.iss.length - 1), scen_changes: Math.max(0, this.scen.length - 1), fix: s.fx ? Object.assign({}, s.fx.n) : null },
      };
    }
  }
  const api = { SCENARIOS, ScenarioRun, P };
  if (typeof module !== 'undefined') module.exports = api; else G.Scen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
