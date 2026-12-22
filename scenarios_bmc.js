/* scenarios_bmc.js - scripted conditions for the BMC panel fault report. */
(function (G) {
  'use strict';
  const P = (typeof module !== 'undefined') ? require('./plant_bmc.js') : G.Plant;
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;
  const set = kw => s => { for (const k in kw) { if (k in s.ui) s.ui[k] = kw[k]; else if (k in s.finj) s.finj[k] = kw[k]; } };
  const ft = (i, v) => s => { s.force_t[i] = v; };
  const rem = b => s => s.remote(b);
  const comp = (d, k, v) => s => { s.comp[d][k].v = v; };
  const fill = l => s => s.fillMilk(l);
  const SCENARIOS = [
    ['cool_base', 'Cooling mode, milk 30 °C, ice bank not charged (baseline)', [], [], 1800],
    ['charge_base', 'Charging mode: build the ice bank (baseline)', [set({ mode_switch: 0 })], [], 1800],
    ['fill_cool', 'Milk filled (300 L at 35 °C) during cooling, 1 h', [], [[120, fill(300), 'milk filled']], 3600],
    ['mains_fail_cool', 'Mains fails during cooling: inverter takes over', [], [[300, set({ mains_on: false }), 'mains OFF']], 1200],
    ['mains_fail_charge', 'Mains fails during charging', [set({ mode_switch: 0 })], [[300, set({ mains_on: false }), 'mains OFF']], 900],
    ['phase_loss', 'Phase B (L3) lost during cooling', [], [[300, set({ phase_loss: true }), 'phase B lost']], 900],
    ['phase_rev', 'Mains phase sequence reversed', [set({ phase_reversal: true })], [], 600],
    ['low_volt', 'Low mains 185 V/phase during cooling', [], [[300, set({ mains_V: 185 }), 'mains 185 V']], 900],
    ['fan1_charge', 'Condenser fan 1 fails while charging', [set({ mode_switch: 0 })], [[300, set({ fan1_fail: true }), 'fan 1 fails']], 1500],
    ['fan2_dcool', 'Condenser fan 2 fails in D_Cooling (MCB 5A open)', [set({ mcb5_trip: true })], [[300, set({ fan2_fail: true }), 'fan 2 fails']], 1500],
    ['ps2_open', 'PS2 opens during cooling (comp 2 high pressure)', [], [[300, set({ ps2_stuck_open: true }), 'PS2 open']], 900],
    ['agitator_fail', 'Agitator fails while cooling milk', [], [[200, set({ agitator_fail: true }), 'agitator fails']], 1500],
    ['sv6_stuck', 'SV6 stuck closed in Cooling', [], [[200, set({ sv6_stuck: true }), 'SV6 stuck']], 900],
    ['storage_warm', 'Ice bank sensors read 28 °C during cooling', [], [[300, ft(2, 28), 'T2 28 °C'], [300, ft(3, 28), 'T3 28 °C']], 1200],
    ['mcb5', 'MCB 5A trips during cooling (DI2 open)', [], [[300, set({ mcb5_trip: true }), 'MCB 5A trips']], 900],
    ['t1_fail', 'Milk sensor T1 fails during cooling', [], [[300, ft(1, -999), 'T1 open']], 900],
    ['t4_fail', 'Comp 1 discharge sensor T4 fails during cooling', [], [[300, ft(4, -999), 'T4 open']], 900],
    ['comp1_locked', 'Compressor 1 locked rotor', [set({ comp1_locked: true })], [], 600],
    ['k1_welded', 'K1 welds, then UI power OFF', [], [[250, set({ k1_welded: true }), 'K1 welds'], [400, set({ power: 0 }), 'UI power OFF']], 700],
    ['switch_float', 'UI cooling/charging switch floating', [], [[200, set({ mode_switch_float: true }), 'switch floats']], 1200],
    ['low_gas', 'Refrigerant leak during cooling', [], [[200, set({ low_gas: true }), 'gas leak']], 1800],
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
        this.st.T5_max = Math.max(this.st.T5_max, s.T[4], s.T[5]); this.st.P1_max = Math.max(this.st.P1_max, s.P[1]); this.st.T1_min = Math.min(this.st.T1_min, s.T[1]);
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
