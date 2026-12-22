/* fixes.js - "what-if" firmware fix layer. Sits between the real firmware and the panel:
   it changes only what the firmware SEES (72 V reading) and what reaches the relays (compressor relays),
   so a proposed firmware change can be tested before Hazrat builds it. The firmware code itself is not changed. */
(function (G) {
  'use strict';
  const DEF = { minoff: false, minoff_s: 180, stagger_s: 10, hyst: false, hyst_delay: 30, hyst_reset: 74, onecomp: false };
  const INFO = {
    minoff: { t: 'Minimum compressor off-time', d: 'After a compressor stops, its relay is held OFF until this time has passed, even if the firmware asks to start it again. With two compressors, the second start also waits the stagger time after the first one.', fixes: 'F1 / B2: short-cycling, restart against high pressure, overload trips' },
    hyst: { t: 'DCVal2 (low battery) hysteresis', d: 'Low battery is reported to the firmware only after the 72 V reading stays below DCVal2 for the delay; it clears only above the reset voltage.', fixes: 'F14: low battery on/off loop on inverter', panel: 'refer' },
    onecomp: { t: 'Only one compressor on battery', d: 'On inverter (no mains) compressor 2 is not allowed while compressor 1 runs. Needs a "mains present" signal in the panel, e.g. K0 auxiliary contact to free DI6.', fixes: 'B10: inverter overload trip when compressor 2 joins', panel: 'bmc' },
  };
  function make(cfg) { const c = Object.assign({}, DEF, cfg || {}); return { cfg: c, st: { lastOff: {}, lastOn: {}, prev: {}, held: {}, low: false, below: null }, n: { minoff: 0, onecomp: 0, hyst: 0 } }; }
  const any = cfg => !!(cfg && (cfg.minoff || cfg.hyst || cfg.onecomp));
  const label = cfg => !any(cfg) ? 'no fixes' : [cfg.minoff && `min off ${cfg.minoff_s} s (stagger ${cfg.stagger_s} s)`, cfg.hyst && `DCVal2 hysteresis ${cfg.hyst_delay} s / ${cfg.hyst_reset} V`, cfg.onecomp && 'one compressor on battery'].filter(Boolean).join(' + ');

  /* Refer: 72 V the firmware measures (volts at the firmware's own scale) -> value the fixed firmware would act on */
  function v72(sim, t, vm, lim) {
    const fx = sim.fx, c = fx.cfg, st = fx.st;
    if (!c.hyst || !(lim > 0)) return vm;
    if (!st.low) {
      if (vm < lim) { if (st.below === null) st.below = t; if (t - st.below >= c.hyst_delay) { st.low = true; fx.n.hyst++; sim.ev(`Fix layer: 72 V below DCVal2 ${lim} V for ${c.hyst_delay} s → low battery latched until > ${c.hyst_reset} V`, 'warn'); } }
      else st.below = null;
      return st.low ? Math.min(vm, lim - 0.3) : Math.max(vm, lim + 0.3);
    }
    if (vm >= c.hyst_reset) { st.low = false; st.below = null; sim.ev(`Fix layer: 72 V back above ${c.hyst_reset} V → low battery cleared`); return vm; }
    return Math.min(vm, lim - 0.3);
  }
  /* relays the firmware asked for -> relays that reach the panel. comp = indexes of compressor relays */
  function relays(sim, R, t, comp) {
    const fx = sim.fx, c = fx.cfg, st = fx.st, out = R.slice();
    if (c.onecomp && comp.length > 1 && String(sim.src || '').startsWith('inverter') && out[comp[0]] && out[comp[1]]) {
      const keep = st.prev[comp[1]] && !st.prev[comp[0]] ? comp[1] : comp[0], drop = keep === comp[0] ? comp[1] : comp[0];
      out[drop] = false;
      if (!st.held['one' + drop]) { st.held['one' + drop] = 1; fx.n.onecomp++; sim.ev(`Fix layer: on battery, R${drop + 1} held OFF (only one compressor allowed)`, 'warn'); }
    } else for (const i of comp) st.held['one' + i] = 0;
    for (const i of comp) {
      if (!R[i]) st.held[i] = 0;
      if (c.minoff && out[i] && !st.prev[i]) {
        const off = t - (st.lastOff[i] ?? -1e9);
        const other = comp.find(j => j !== i && st.prev[j] && t - (st.lastOn[j] ?? -1e9) < c.stagger_s);
        if (off < c.minoff_s) {
          out[i] = false;
          if (!st.held[i]) { st.held[i] = 1; fx.n.minoff++; sim.ev(`Fix layer: R${i + 1} start held, compressor off only ${Math.round(off)} s (min ${c.minoff_s} s)`, 'warn'); }
        } else if (other !== undefined) {
          out[i] = false;
          if (st.held[i] !== 2) { st.held[i] = 2; sim.ev(`Fix layer: R${i + 1} start waits ${c.stagger_s} s after R${other + 1} (stagger)`); }
        } else st.held[i] = 0;
      }
      if (st.prev[i] && !out[i]) st.lastOff[i] = t;
      if (!st.prev[i] && out[i]) st.lastOn[i] = t;
      st.prev[i] = out[i];
    }
    return out;
  }
  const api = { DEF, INFO, make, any, label, v72, relays };
  if (typeof module !== 'undefined') module.exports = api; else G.Fix = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
