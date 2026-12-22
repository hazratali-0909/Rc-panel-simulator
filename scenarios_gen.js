/* scenarios_gen.js - test conditions made from a Panel builder config (custom panels). Same runner as the other panels.
   Usage: Scen = ScenGen.build(Plant)  (Plant = PlantGen.build(config)). */
(function (G) {
  'use strict';
  const Fix = (typeof module !== 'undefined') ? require('./fixes.js') : G.Fix;
  function build(P) {
    const C = P.cfg;
    const set = kw => s => { for (const k in kw) { if (k in s.ui) s.ui[k] = kw[k]; else if (k in s.finj) s.finj[k] = kw[k]; } };
    const ft = (i, v) => s => { s.force_t[i] = v; };
    const fdi = (i, v) => s => { s.force_di[i] = v; };
    const L = [
      ['base_cool', 'Cooling mode, normal mains (baseline)', [], [], 1800],
      ['base_charge', 'Mode switch on Charging (baseline)', [set({ mode_switch: 0 })], [], 1200],
      ['power_cycle', 'Unit switched OFF and ON again from the UI', [], [[400, set({ power: 0 }), 'UI power OFF'], [460, set({ power: 1 }), 'UI power ON']], 1200],
      ['mains_fail', `Mains fails during cooling${C.supply.inverter ? ' (inverter takes over)' : ''}`, [], [[300, set({ mains_on: false }), 'mains OFF']], 1200],
      ['mains_return', 'Mains off for 2 min, then back', [], [[300, set({ mains_on: false }), 'mains OFF'], [420, set({ mains_on: true }), 'mains ON']], 1200],
      ['low_volt', 'Low mains 180 V during cooling', [], [[300, set({ mains_V: 180 }), 'mains 180 V']], 900],
      ['hot_day', 'Hot day: ambient 45 °C', [set({ Ta: 45 })], [], 1800],
    ];
    if (C.supply.phases === 3) L.push(['phase_loss', 'Mains phase L3 lost during cooling', [], [[300, set({ phase_loss: true }), 'phase L3 lost']], 900]);
    if (C.supply.battery) L.push(['batt_low', 'Battery nearly flat (68 V) during a mains failure', [set({ li_V_ocv: 68.5 })], [[300, set({ mains_on: false }), 'mains OFF']], 1200]);
    if (Object.values(C.di).some(d => d.type === 'door')) L.push(['door', 'Door open 3 minutes during cooling', [], [[300, set({ door_open: true }), 'door open'], [480, set({ door_open: false }), 'door closed']], 1200]);
    for (let i = 1; i <= 10; i++) { const d = C.di[i]; if (['hp', 'lp', 'oload', 'mcb', 'level', 'flow'].includes(d.type)) L.push([`di${i}`, `DI${i} ${d.name} opens for 2 min`, [], [[300, fdi(i, false), `DI${i} open`], [420, fdi(i, null), `DI${i} normal`]], 1000]); }
    for (let i = 1; i <= 9; i++) { const r = C.relays[i]; if (r.type === 'fan_cond' || r.type === 'fan_evap' || r.type === 'pump' || r.type === 'agitator') L.push([`load${i}`, `${r.name} (R${i}) fails during cooling`, [], [[300, set({ ['load' + i]: true }), `${r.name} fails`]], 1500]); }
    for (let i = 1; i <= 9; i++) { const r = C.relays[i]; if (r.type === 'compressor') L.push([`lock${i}`, `${r.name} locked rotor`, [set({ ['lock' + i]: true })], [], 900]); }
    for (let i = 1; i <= 5; i++) if (C.temps[i].loc !== 'none') L.push([`t${i}_fail`, `Sensor ${P.T_NAME[i]} fails (open)`, [], [[300, ft(i, -999), `T${i} open`]], 900]);
    for (let i = 1; i <= 3; i++) if (C.press[i].loc !== 'none') L.push([`p${i}_wire`, `Pressure sensor A/${i - 1} wire broken`, [], [[300, set({ ['pwire' + i]: true }), `A/${i - 1} broken`]], 900]);
    if (P.FAULT_INJ.low_gas) L.push(['low_gas', 'Refrigerant leak during cooling', [], [[200, set({ low_gas: true }), 'gas leak']], 1800]);
    L.push(['switch_float', 'UI mode switch floating', [], [[200, set({ mode_switch_float: true }), 'switch floats']], 1200]);
    L.push(['rs485', 'RS485 link UI ↔ main broken', [], [[300, set({ rs485_fail: true }), 'RS485 broken']], 900]);

    class ScenarioRun {
      constructor(image, compData, sc, opts) {
        [this.id, this.desc, this.setup, this.actions, this.dur] = sc;
        this.s = new P.Sim(image, compData || {});
        this.s.ui.emulate_ui = false;
        if (opts && opts.fixes && Fix.any(opts.fixes)) this.s.fx = Fix.make(opts.fixes);
        for (const f of this.setup) f(this.s);
        this.acts = this.actions.slice().sort((a, b) => a[0] - b[0]); this.marks = [];
        this.st = { VL_min: 1e9, I_max: 0, disc_max: -1e9, P_max: 0 };
        this.scen = []; this.iss = []; this.done = false;
      }
      advance(sec, dt = 0.25) {
        const s = this.s, end = Math.min(this.dur, s.t + sec);
        while (s.t < end) {
          while (this.acts.length && s.t >= this.acts[0][0]) { const [, fn, lbl] = this.acts.shift(); fn(s); this.marks.push([Math.round(s.t), lbl]); }
          s.step(dt);
          if (s.t > 30) this.st.VL_min = Math.min(this.st.VL_min, s.VL);
          this.st.I_max = Math.max(this.st.I_max, s.Iph[0]);
          for (const n in s.cp) { this.st.disc_max = Math.max(this.st.disc_max, s.th.disc[n]); this.st.P_max = Math.max(this.st.P_max, s.cp[n].ph); }
          if (!this.scen.length || this.scen[this.scen.length - 1][1] !== s.fw.scen) this.scen.push([Math.round(s.t), s.fw.scen]);
          if (!this.iss.length || this.iss[this.iss.length - 1][1] !== s.fw.issue) this.iss.push([Math.round(s.t), s.fw.issue]);
        }
        if (s.t >= this.dur) this.done = true;
        return s.t / this.dur;
      }
      result() {
        const s = this.s, r1 = x => Math.round(x * 10) / 10, SEV = { FAIL: 0, WARN: 1, INFO: 2 };
        return {
          id: this.id, desc: this.desc, duration: this.dur, actions: this.marks,
          scenarios: this.scen.slice(0, 40).map(([t, v]) => [t, P.SCEN[v] ?? v]),
          issues: this.iss.slice(0, 40).map(([t, v]) => [t, `${v} ${P.ISSUE[v] || ''}`]),
          faults: s.activeFaults().filter(f => f.sev).sort((a, b) => (SEV[a.sev] - SEV[b.sev]) || a.first - b.first).map(f => ({ sev: f.sev, title: f.title, detail: f.detail, fix: f.fix, first: f.first, count: f.count })),
          stats: { VL_min: r1(this.st.VL_min), I_max: r1(this.st.I_max), T5_max: r1(this.st.disc_max), P1_max: r1(this.st.P_max), T1_end: r1(s.spaceT()),
            comp_starts: s.compStarts || 0, ctrl_boots: s.boots, issue_changes: Math.max(0, this.iss.length - 1), scen_changes: Math.max(0, this.scen.length - 1), fix: s.fx ? Object.assign({}, s.fx.n) : null },
        };
      }
    }
    return { SCENARIOS: L, ScenarioRun, P };
  }
  const api = { build };
  if (typeof module !== 'undefined') module.exports = api; else G.ScenGen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
