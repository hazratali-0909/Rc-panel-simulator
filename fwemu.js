/* fwemu.js - runs the main-board firmware image on armcpu.js with simulated inputs/outputs.
   Same hooks as the desktop version (fwemu.py). */
(function (G) {
  'use strict';
  const A = (typeof module !== 'undefined') ? require('./armcpu.js') : G.ArmCpu;
  const { Mem, Cpu, FLASH, FLASH_SZ, RAM, RAM_SZ, STK } = A;
  const STOP = 0x0FFFFFF0, SLICE = 3000000;
  const NEEDED = ['StartMainTask', 'StartTaskSlave', 'SetOutput', 'GetDigInp', 'GetTemp', 'GetPressureBar', 'GetDCVoltage',
    'osDelay', 'sys', 'ModbusDATA', 'RemoteCmd_OnMessage', 'current_power_state'];
  const f2u = x => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, x, true); return b.getUint32(0, true); };
  const u2f = x => { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, x >>> 0, true); return b.getFloat32(0, true); };

  /* image = {segments:[{addr, data(Uint8Array)}], syms:{name:addr}, name} */
  function parseElf(buf, needed) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    if (dv.getUint32(0, false) !== 0x7f454c46) throw new Error('This is not an ELF file');
    const phoff = dv.getUint32(28, true), phent = dv.getUint16(42, true), phnum = dv.getUint16(44, true);
    const shoff = dv.getUint32(32, true), shent = dv.getUint16(46, true), shnum = dv.getUint16(48, true);
    const segments = [];
    for (let i = 0; i < phnum; i++) {
      const o = phoff + i * phent;
      if (dv.getUint32(o, true) !== 1) continue;
      const off = dv.getUint32(o + 4, true), vaddr = dv.getUint32(o + 8, true), paddr = dv.getUint32(o + 12, true), fsz = dv.getUint32(o + 16, true);
      if (!fsz) continue;
      const data = u8.slice(off, off + fsz);
      segments.push({ addr: paddr, data });
      if (vaddr !== paddr) segments.push({ addr: vaddr, data });
    }
    const secs = [];
    for (let i = 0; i < shnum; i++) {
      const o = shoff + i * shent;
      secs.push({ type: dv.getUint32(o + 4, true), off: dv.getUint32(o + 16, true), size: dv.getUint32(o + 20, true), link: dv.getUint32(o + 24, true) });
    }
    const syms = {};
    const st = secs.find(s => s.type === 2);
    if (st) {
      const str = secs[st.link];
      for (let p = st.off; p < st.off + st.size; p += 16) {
        const nm = dv.getUint32(p, true), val = dv.getUint32(p + 4, true), info = u8[p + 12], typ = info & 15;
        if (!nm || (typ !== 1 && typ !== 2)) continue;
        let e = str.off + nm, s = '';
        while (u8[e]) s += String.fromCharCode(u8[e++]);
        if (!(s in syms)) syms[s] = typ === 2 ? (val & ~1) >>> 0 : val;
      }
    }
    const missing = (needed || NEEDED).filter(n => !(n in syms));
    if (missing.length) throw new Error('Not found in this firmware: ' + missing.join(', '));
    let vars = null;
    try { const D = (typeof module !== 'undefined') ? require('./dwarf.js') : G.Dwarf; if (D) vars = D.filterVars(D.layout(buf)); } catch (e) { vars = null; }
    return { segments, syms, vars };
  }

  class FirmwareEmu {
    constructor(image) {
      this.img = image; this.syms = image.syms; this.vmap = {};
      if (image.vars) for (const l of Object.values(image.vars)) for (const v of l) this.vmap[v[0]] = v;
      this.mem = new Mem(); this.cpu = new Cpu(this.mem);
      for (const s of image.segments) this.mem.write(s.addr, s.data);
      this.inputs = { di: Array(11).fill(false), temp: [0, 25, 25, 25, 25, 25], pressure: [0, 10, 10, 0], pstat: [0, 0, 0, 0], dc: [0, 12.8, 72], adcPin: null };
      this.relays = Array(9).fill(false); this.now = 0; this.log = []; this.evlog = []; this.err = null;
      this._hooks();
      this.tasks = [['main', 'StartMainTask', STK + 0x8000], ['slave', 'StartTaskSlave', STK + 0x10000 - 0x10]]
        .map(([n, s, top]) => ({ name: n, entry: this.syms[s], top, ctx: null, wake: 0, started: false, done: false }));
    }
    rd32(a) { return this.mem.r32(a); }
    rdf(a) { return u2f(this.mem.r32(a)); }
    rd8(a) { return this.mem.r8(a); }
    cstr(a) { let s = ''; for (let i = 0; i < 200; i++) { const c = this.mem.r8(a + i); if (!c) break; s += String.fromCharCode(c); } return s; }
    ret(v, isF) { const r = this.cpu.r; if (v !== null && v !== undefined) r[0] = isF ? f2u(v) : (v >>> 0); r[15] = r[14] | 1; }
    _h(name, fn) { const a = this.syms[name]; if (a !== undefined && a >= FLASH && a < FLASH + FLASH_SZ) this.cpu.hook(a, fn); }
    _stub(name, v = 0) { this._h(name, () => this.ret(v)); }
    _block(ms, ret = 0) {
      const r = this.cpu.r; r[0] = ret; r[15] = r[14] | 1;
      this.cur.wake = this.now + ms; this.cur.ctx = this.cpu.save(); this.yielded = true; this.cpu.stop = true;
    }
    _hooks() {
      const r = this.cpu.r, I = () => this.inputs;
      this._h('osDelay', () => this._block(Math.max(1, r[0])));
      this._h('vTaskDelay', () => this._block(Math.max(1, r[0])));
      for (const n of ['osKernelGetTickCount', 'xTaskGetTickCount', 'HAL_GetTick']) this._h(n, () => this.ret(this.now));
      this._h('xQueueSemaphoreTake', () => this._block(100, 1));
      for (const n of ['xQueueGenericSend', 'xQueueGenericSendFromISR', 'osSemaphoreRelease', 'osMutexRelease']) this._stub(n, 1);
      this._stub('osMutexAcquire', 0);
      for (const n of ['vPortEnterCritical', 'vPortExitCritical']) this._stub(n, 0);
      this._h('GetDigInp', () => { const i = r[0] & 255; this.ret(i > 0 && i < 11 && I().di[i] ? 1 : 0); });
      this._h('GetTemp', () => { const i = r[0] & 255; this.ret(i > 0 && i < 6 ? I().temp[i] : -999, true); });
      this._h('GetPressureBar', () => {
        const ch = r[0] & 255, st = r[1];
        if (st) this.mem.w8(st, ch > 0 && ch < 4 ? I().pstat[ch] : 1);
        this.ret(ch > 0 && ch < 4 ? I().pressure[ch] : 0, true);
      });
      if (this.syms.Read_ADC_Channel !== undefined && this.syms.adc_initialized !== undefined) {
        // real path: GetDCVoltage -> Read_ADC_Channel(ch) -> raw*3.3/4095*factor, computed by the firmware itself
        this.mem.w8(this.syms.adc_initialized, 1);
        this._h('Read_ADC_Channel', () => {
          const ch = r[0] >>> 0, src = ch === 1 ? 1 : 2, pin = I().adcPin ? I().adcPin[src] : I().dc[src] / (src === 1 ? 5.7 : 34);
          this.lastRaw = this.lastRaw || [0, 0, 0]; const raw = Math.max(0, Math.min(4095, Math.round(pin / 3.3 * 4095))); this.lastRaw[src] = raw;
          this.ret(raw);
        });
      } else this._h('GetDCVoltage', () => { const s = r[0] & 255; this.ret(s > 0 && s < 3 ? I().dc[s] : 0, true); });
      this._stub('HAL_GPIO_ReadPin', 0);
      this._h('SetOutput', () => {
        const sp = r[13];
        const v = [r[0], r[1], r[2], r[3], this.mem.r32(sp), this.mem.r32(sp + 4), this.mem.r32(sp + 8), this.mem.r32(sp + 12), this.mem.r32(sp + 16)].map(x => !!(x & 1));
        this.relays = v; this.ret(0);
      });
      this._stub('HAL_GPIO_WritePin', 0);
      this._stub('start_module', 0);
      this._stub('Setpoints_ReadFromFile', 0xFFFFFFFE);
      this._stub('Setpoints_SaveToFile', 0);
      this._stub('Config_LoadInterval', 0); this._stub('Config_LoadSerial', 0);
      this._stub('Config_SaveInterval', 1); this._stub('Config_SaveSerial', 1);
      this._stub('EvLog_RequestUpload', 0);
      this._h('EvLog', () => { this.evlog.push([this.now, this.cstr(r[0])]); this.ret(0); });
      this._h('push_ack', () => { this.log.push([this.now, `ack id=${r[0]} ok=${r[1] & 1} ${r[2] ? this.cstr(r[2]) : ''}`]); this.ret(0); });
      for (const n of ['MQTT_Publish_LiveUpdate', 'MQTT_Publish_Telemetry', 'printf', 'puts', 'putchar', '_write']) this._stub(n, 0);
    }
    _runTask(t) {
      const c = this.cpu; this.cur = t; this.yielded = false;
      if (!t.started) { t.started = true; c.r.fill(0); c.r[13] = t.top; c.r[14] = STOP | 1; c.r[15] = t.entry; }
      else c.restore(t.ctx);
      const res = c.run(STOP, SLICE);
      if (res === 'error') throw new Error(`CPU: ${c.err} (task ${t.name})`);
      if (!this.yielded) {
        if (res === 'until') t.done = true;
        else { t.ctx = c.save(); t.wake = this.now + 1; }
      }
    }
    runUntil(ms) {
      for (;;) {
        const ready = this.tasks.filter(t => !t.done);
        if (!ready.length) break;
        const nxt = ready.reduce((a, b) => (b.wake < a.wake ? b : a));
        if (nxt.wake > ms) { this.now = ms; break; }
        this.now = Math.max(this.now, nxt.wake);
        this._runTask(nxt);
      }
    }
    /* test patch: replace the 72 V scale constant (34.0f) in GetDCVoltage's literal pool */
    setFactor72(f) {
      if (this._f72addr === undefined) {
        this._f72addr = null; const a0 = this.syms.GetDCVoltage;
        if (a0) for (let a = a0; a < a0 + 0x80; a += 2) if (this.mem.r32(a) === f2u(34) && (a & 3) === 0) { this._f72addr = a; break; }
      }
      if (this._f72addr === null) return false;
      const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, f2u(f), true); this.mem.write(this._f72addr, b); return true;
    }
    sysAddr() { return this.syms.sys; }
    /* offset of a sys field from the debug info of this firmware; fallback = offset known for the built-in firmware */
    so(name, fb) { const v = this.vmap[name]; return v ? v[1] - this.syms.sys : fb; }
    readVar(v) {
      const [, a, k] = v, m = this.mem;
      switch (k) {
        case 'u8': return m.r8(a); case 'i8': { const x = m.r8(a); return x > 127 ? x - 256 : x; }
        case 'u16': return m.r16(a); case 'i16': { const x = m.r16(a); return x > 32767 ? x - 65536 : x; }
        case 'u32': case 'ptr': return m.r32(a) >>> 0; case 'i32': return m.r32(a) | 0;
        case 'f32': return u2f(m.r32(a)); case 'f64': { const b = new DataView(new ArrayBuffer(8)); b.setUint32(0, m.r32(a), true); b.setUint32(4, m.r32(a + 4), true); return b.getFloat64(0, true); }
        case 'u64': case 'i64': return m.r32(a) >>> 0;
      }
      return null;
    }
    writeVar(v, x) {
      const [, a, k] = v, m = this.mem;
      if (k === 'f32') m.w32(a, f2u(+x)); else if (/8$/.test(k)) m.w8(a, +x & 255); else if (/16$/.test(k)) m.w16(a, +x & 0xFFFF); else if (k !== 'f64') m.w32(a, +x >>> 0);
    }
    modbus(i, v) { const a = this.syms.ModbusDATA + 2 * i; if (v === undefined) return this.mem.r16(a); this.mem.w16(a, v & 0xFFFF); }
    cmdKey() {
      if (this._key === undefined && this.img.key) this._key = this.img.key;
      if (this._key === undefined) {
        const f = this.mem.flash, pat = [0, 98, 97, 100, 95, 107, 101, 121, 0]; // \0bad_key\0
        let i = -1;
        outer: for (let p = 0; p < f.length - 9; p++) { for (let k = 0; k < 9; k++) if (f[p + k] !== pat[k]) continue outer; i = p; break; }
        let j = i - 1; while (j > 0 && f[j]) j--;
        this._key = i > 0 ? String.fromCharCode(...f.slice(j + 1, i)) : '';
      }
      return this._key;
    }
    remote(payload) {
      const buf = RAM + RAM_SZ - 0x400, enc = new TextEncoder().encode(payload).slice(0, 0x3F0);
      this.mem.write(buf, enc); this.mem.w8(buf + enc.length, 0);
      const c = this.cpu, saved = c.save();
      c.r[13] = STK + 0x4000; c.r[14] = STOP | 1; c.r[0] = buf; c.r[15] = this.syms.RemoteCmd_OnMessage;
      this.cur = { wake: 0 }; this.yielded = false;
      try { const res = c.run(STOP, SLICE); if (res === 'error') throw new Error(c.err); }
      finally { c.restore(saved); }
    }
  }
  function b64(s) { if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64')); const b = atob(s), o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; }
  function imageFromJson(j) {
    const segments = [{ addr: 0x08000000 + j.flash_lo, data: b64(j.flash) }].concat(j.data.map(d => ({ addr: d.addr, data: b64(d.b64) })));
    return { segments, syms: j.syms, name: j.name, key: j.key, vars: j.vars || null };
  }
  const api = { FirmwareEmu, parseElf, imageFromJson, f2u, u2f, b64, NEEDED };
  if (typeof module !== 'undefined') module.exports = api; else G.FwEmu = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
