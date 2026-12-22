/* uiemu.js - runs the UI board firmware (RC_UI) on armcpu.js: 16x4 HD44780 LCD, buttons B1-B5, mode switch SW6,
   relay LEDs, Modbus master queries answered directly from the main board's register array. */
(function (G) {
  'use strict';
  const A = (typeof module !== 'undefined') ? require('./armcpu.js') : G.ArmCpu;
  const F = (typeof module !== 'undefined') ? require('./fwemu.js') : G.FwEmu;
  const { Mem, Cpu, FLASH, FLASH_SZ, STK } = A;
  const STOP = 0x0FFFFFF0, SLICE = 3000000;
  const UI_NEEDED = ['StartDefaultTask', 'StartTaskMaster', 'ModbusQuery', 'Button_Read', 'lcd_write_command', 'lcd_write_data', 'osDelay', 'ulTaskGenericNotifyTake', 'ModbusDATA'];
  const ROWS = [0x00, 0x40, 0x10, 0x50];

  class UiEmu {
    constructor(image) {
      this.img = image; this.syms = image.syms; this.mem = new Mem(); this.cpu = new Cpu(this.mem);
      for (const s of image.segments) this.mem.write(s.addr, s.data);
      this.now = 0; this.buttons = [0, 0, 0, 0, 0, 0, 1]; this.leds = 0; this.mainEmu = null; this.halted = null; this.queries = 0; this.qerr = 0;
      this.ddram = new Uint8Array(128).fill(32); this.cgram = new Uint8Array(64); this.ac = 0; this.cg = false; this.dispOn = true; this.inc = true;
      this._hooks();
      this.tasks = [['ui-main', 'StartDefaultTask', STK + 0x6000], ['ui-modbus', 'StartTaskMaster', STK + 0xC000]]
        .map(([n, s, top]) => ({ name: n, entry: this.syms[s], top, ctx: null, wake: 0, started: false, done: false }));
    }
    ret(v) { const r = this.cpu.r; if (v !== null && v !== undefined) r[0] = v >>> 0; r[15] = r[14] | 1; }
    _h(n, fn) { const a = this.syms[n]; if (a !== undefined && a >= FLASH && a < FLASH + FLASH_SZ) this.cpu.hook(a, fn); }
    _stub(n, v = 0) { this._h(n, () => this.ret(v)); }
    _block(ms, ret = 0) { const r = this.cpu.r; r[0] = ret; r[15] = r[14] | 1; this.cur.wake = this.now + ms; this.cur.ctx = this.cpu.save(); this.yielded = true; this.cpu.stop = true; }
    _hooks() {
      const r = this.cpu.r;
      for (const n of ['osDelay', 'vTaskDelay', 'HAL_Delay']) this._h(n, () => this._block(Math.max(1, r[0])));
      for (const n of ['osKernelGetTickCount', 'xTaskGetTickCount', 'HAL_GetTick']) this._h(n, () => this.ret(this.now));
      this._h('ulTaskGenericNotifyTake', () => this._block(25, this.lastQ));
      this._h('ModbusQuery', () => this._query());
      this._h('Button_Read', () => { const b = r[0] & 255; this.ret(b >= 1 && b <= 6 ? (this.buttons[b] ? 1 : 0) : 0); });
      this._h('lcd_write_command', () => { this._cmd(r[1] & 255); this.ret(0); });
      this._h('lcd_write_data', () => { this._data(r[1] & 255); this.ret(0); });
      this._h('RelayLED_UpdateAll', () => { this.leds = r[0] & 0xFFFF; this.ret(0); });
      this._h('ota_enter_bootloader', () => { this.halted = 'UI bootloader (firmware update requested)'; this._block(1e9); });
      for (const n of ['HAL_GPIO_WritePin', 'vTaskSuspendAll', 'xQueueGenericSend', 'vPortEnterCritical', 'vPortExitCritical']) this._stub(n, n === 'xQueueGenericSend' ? 1 : 0);
      this._stub('HAL_GPIO_ReadPin', 1); this._stub('xTaskResumeAll', 0);
      this._h('xQueueSemaphoreTake', () => this.ret(1));
    }
    // HD44780
    _cmd(c) {
      if (c & 0x80) { this.ac = c & 0x7F; this.cg = false; }
      else if (c & 0x40) { this.ac = c & 0x3F; this.cg = true; }
      else if (c & 0x20) { /* function set */ }
      else if (c & 0x10) { /* shift */ }
      else if (c & 0x08) { this.dispOn = !!(c & 4); }
      else if (c & 0x04) { this.inc = !!(c & 2); }
      else if (c & 0x02) { this.ac = 0; this.cg = false; }
      else if (c & 0x01) { this.ddram.fill(32); this.ac = 0; this.cg = false; }
    }
    _data(d) {
      if (this.cg) { this.cgram[this.ac & 63] = d; this.ac = (this.ac + 1) & 63; }
      else { this.ddram[this.ac & 127] = d; this.ac = (this.ac + (this.inc ? 1 : 127)) & 127; }
    }
    lines() { return ROWS.map(a => Array.from(this.ddram.slice(a, a + 16))); }
    text() {
      const map = c => c === 0xDF ? '°' : c === 0x7E ? '→' : c === 0x7F ? '←' : c < 8 ? '▒' : (c >= 32 && c < 127 ? String.fromCharCode(c) : '?');
      return this.lines().map(l => l.map(map).join(''));
    }
    // Modbus master -> main board registers (UI is master, main board is slave)
    _query() {
      const r = this.cpu.r, sp = r[13];
      const id = r[1] & 255, fct = (r[1] >> 8) & 255, add = (r[1] >>> 16) & 0xFFFF, n = r[2] & 0xFFFF, buf = r[3];
      const main = this.mainEmu;
      this.queries++;
      if (!main) { this.lastQ = 17; this.qerr++; this.ret(0); return; }      // ERR_TIME_OUT: no slave
      if (fct === 3 || fct === 4) for (let i = 0; i < n; i++) this.mem.w16(buf + 2 * i, main.modbus(add + i));
      else if (fct === 6) main.modbus(add, this.mem.r16(buf));
      else if (fct === 16) for (let i = 0; i < n; i++) main.modbus(add + i, this.mem.r16(buf + 2 * i));
      this.lastQ = 20; this.lastFct = fct;
      this.ret(0);
    }
    _runTask(t) {
      const c = this.cpu; this.cur = t; this.yielded = false;
      if (!t.started) { t.started = true; c.r.fill(0); c.r[13] = t.top; c.r[14] = STOP | 1; c.r[15] = t.entry; }
      else c.restore(t.ctx);
      const res = c.run(STOP, SLICE);
      if (res === 'error') throw new Error(`UI CPU: ${c.err} (task ${t.name})`);
      if (!this.yielded) { if (res === 'until') t.done = true; else { t.ctx = c.save(); t.wake = this.now + 1; } }
    }
    runUntil(ms) {
      for (;;) {
        const ready = this.tasks.filter(t => !t.done); if (!ready.length) break;
        const nxt = ready.reduce((a, b) => (b.wake < a.wake ? b : a));
        if (nxt.wake > ms) { this.now = ms; break; }
        this.now = Math.max(this.now, nxt.wake); this._runTask(nxt);
      }
    }
    reg(i) { return this.mem.r16(this.syms.ModbusDATA + 2 * i); }
    u8(name) { return this.syms[name] !== undefined ? this.mem.r8(this.syms[name]) : null; }
  }
  const api = { UiEmu, UI_NEEDED };
  if (typeof module !== 'undefined') module.exports = api; else G.UiEmuMod = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
