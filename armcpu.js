/* armcpu.js - small ARMv6-M (Cortex-M0/M0+) Thumb interpreter.
   Runs the STM32G071 firmware image instruction by instruction. Peripherals read as 0. */
(function (G) {
  'use strict';
  const FLASH = 0x08000000, FLASH_SZ = 0x20000, RAM = 0x20000000, RAM_SZ = 0x9000, STK = 0x30000000, STK_SZ = 0x10000;

  class Mem {
    constructor() {
      this.flash = new Uint8Array(FLASH_SZ); this.ram = new Uint8Array(RAM_SZ); this.stk = new Uint8Array(STK_SZ);
      this.fv = new DataView(this.flash.buffer); this.rv = new DataView(this.ram.buffer); this.sv = new DataView(this.stk.buffer);
      this.bad = 0;
    }
    reg(a) {
      if (a >= RAM && a < RAM + RAM_SZ) return [this.rv, a - RAM];
      if (a >= FLASH && a < FLASH + FLASH_SZ) return [this.fv, a - FLASH];
      if (a >= STK && a < STK + STK_SZ) return [this.sv, a - STK];
      if (a < FLASH_SZ) return [this.fv, a];                 // boot alias
      return null;                                             // peripheral / unmapped
    }
    r8(a) { const r = this.reg(a); return r ? r[0].getUint8(r[1]) : 0; }
    r16(a) { const r = this.reg(a); return r ? r[0].getUint16(r[1], true) : 0; }
    r32(a) { const r = this.reg(a); return r ? r[0].getUint32(r[1], true) : 0; }
    w8(a, v) { const r = this.reg(a); if (r && r[0] !== this.fv) r[0].setUint8(r[1], v); else this.bad++; }
    w16(a, v) { const r = this.reg(a); if (r && r[0] !== this.fv) r[0].setUint16(r[1], v, true); else this.bad++; }
    w32(a, v) { const r = this.reg(a); if (r && r[0] !== this.fv) r[0].setUint32(r[1], v >>> 0, true); else this.bad++; }
    write(a, bytes) { for (let i = 0; i < bytes.length; i++) { const r = this.reg(a + i); if (r) r[0].setUint8(r[1], bytes[i]); } }
    read(a, n) { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = this.r8(a + i); return o; }
  }

  class Cpu {
    constructor(mem) {
      this.m = mem; this.r = new Uint32Array(16); this.N = 0; this.Z = 0; this.C = 0; this.V = 0;
      this.hooks = new Int32Array(FLASH_SZ >> 1).fill(-1); this.hookFns = []; this.stop = false; this.count = 0;
    }
    hook(addr, fn) { const i = this.hookFns.push(fn) - 1; this.hooks[(addr - FLASH) >> 1] = i; }
    save() { return { r: Uint32Array.from(this.r), f: [this.N, this.Z, this.C, this.V] }; }
    restore(c) { this.r.set(c.r); [this.N, this.Z, this.C, this.V] = c.f; }
    nz(x) { this.N = x >>> 31; this.Z = (x >>> 0) === 0 ? 1 : 0; }
    add(a, b, c) { // returns a+b+c with flags
      a >>>= 0; b >>>= 0; const s = a + b + c, r = s >>> 0;
      this.C = s > 0xFFFFFFFF ? 1 : 0; this.V = ((~(a ^ b) & (a ^ r)) >>> 31); this.nz(r); return r;
    }
    sub(a, b) { return this.add(a, (~b) >>> 0, 1); }
    cond(c) {
      switch (c) {
        case 0: return this.Z; case 1: return !this.Z; case 2: return this.C; case 3: return !this.C;
        case 4: return this.N; case 5: return !this.N; case 6: return this.V; case 7: return !this.V;
        case 8: return this.C && !this.Z; case 9: return !this.C || this.Z; case 10: return this.N === this.V;
        case 11: return this.N !== this.V; case 12: return !this.Z && this.N === this.V; case 13: return this.Z || this.N !== this.V;
        default: return true;
      }
    }
    /* run until stop flag, until pc == until, or n instructions. returns 'stop'|'until'|'count' */
    run(until, n) {
      const r = this.r, m = this.m, hooks = this.hooks;
      this.stop = false;
      for (let k = 0; k < n; k++) {
        const pc = r[15] & ~1;
        if (pc === until) return 'until';
        const hi = (pc - FLASH) >>> 1;
        if (hi < hooks.length && hooks[hi] >= 0) {
          r[15] = pc; this.hookFns[hooks[hi]](); if (this.stop) return 'stop';
          if ((r[15] & ~1) !== pc) continue;
        }
        const op = m.r16(pc);
        let npc = pc + 2;
        const top = op >>> 11;
        switch (top) {
          case 0: case 1: case 2: { // shifts imm
            const imm = (op >> 6) & 31, rm = (op >> 3) & 7, rd = op & 7, v = r[rm];
            let res;
            if (top === 0) { if (imm === 0) res = v; else { this.C = (v >>> (32 - imm)) & 1; res = (v << imm) >>> 0; } }
            else if (top === 1) { const s = imm || 32; this.C = (v >>> (s - 1)) & 1; res = s === 32 ? 0 : v >>> s; }
            else { const s = imm || 32; this.C = ((v | 0) >> (s - 1)) & 1; res = s === 32 ? ((v | 0) >> 31) >>> 0 : ((v | 0) >> s) >>> 0; }
            r[rd] = res; this.nz(res); break;
          }
          case 3: { // add/sub reg/imm3
            const I = (op >> 10) & 1, sub = (op >> 9) & 1, x = (op >> 6) & 7, rn = (op >> 3) & 7, rd = op & 7;
            const b = I ? x : r[x];
            r[rd] = sub ? this.sub(r[rn], b) : this.add(r[rn], b, 0); break;
          }
          case 4: { const rd = (op >> 8) & 7; r[rd] = op & 255; this.nz(r[rd]); break; }                 // MOVS
          case 5: { this.sub(r[(op >> 8) & 7], op & 255); break; }                                          // CMP
          case 6: { const rd = (op >> 8) & 7; r[rd] = this.add(r[rd], op & 255, 0); break; }               // ADDS
          case 7: { const rd = (op >> 8) & 7; r[rd] = this.sub(r[rd], op & 255); break; }                  // SUBS
          case 8: {
            if ((op & 0xFC00) === 0x4000) { // data processing
              const o = (op >> 6) & 15, rm = (op >> 3) & 7, rd = op & 7, a = r[rd], b = r[rm];
              let res;
              switch (o) {
                case 0: res = (a & b) >>> 0; r[rd] = res; this.nz(res); break;
                case 1: res = (a ^ b) >>> 0; r[rd] = res; this.nz(res); break;
                case 2: { const s = b & 255; if (s === 0) res = a; else if (s < 32) { this.C = (a >>> (32 - s)) & 1; res = (a << s) >>> 0; } else { this.C = s === 32 ? a & 1 : 0; res = 0; } r[rd] = res; this.nz(res); break; }
                case 3: { const s = b & 255; if (s === 0) res = a; else if (s < 32) { this.C = (a >>> (s - 1)) & 1; res = a >>> s; } else { this.C = s === 32 ? a >>> 31 : 0; res = 0; } r[rd] = res; this.nz(res); break; }
                case 4: { const s = b & 255; if (s === 0) res = a; else if (s < 32) { this.C = ((a | 0) >> (s - 1)) & 1; res = ((a | 0) >> s) >>> 0; } else { this.C = a >>> 31; res = this.C ? 0xFFFFFFFF : 0; } r[rd] = res; this.nz(res); break; }
                case 5: r[rd] = this.add(a, b, this.C); break;
                case 6: r[rd] = this.add(a, (~b) >>> 0, this.C); break;
                case 7: { const s = b & 255; if (s === 0) res = a; else { const t = s & 31; res = t ? ((a >>> t) | (a << (32 - t))) >>> 0 : a; this.C = res >>> 31; } r[rd] = res; this.nz(res); break; }
                case 8: this.nz((a & b) >>> 0); break;
                case 9: r[rd] = this.sub(0, b); break;
                case 10: this.sub(a, b); break;
                case 11: this.add(a, b, 0); break;
                case 12: res = (a | b) >>> 0; r[rd] = res; this.nz(res); break;
                case 13: res = Math.imul(a, b) >>> 0; r[rd] = res; this.nz(res); break;
                case 14: res = (a & ~b) >>> 0; r[rd] = res; this.nz(res); break;
                case 15: res = (~b) >>> 0; r[rd] = res; this.nz(res); break;
              }
            } else if ((op & 0xFC00) === 0x4400) { // hi register ops / BX
              const o = (op >> 8) & 3, rm = (op >> 3) & 15, rd = (op & 7) | ((op >> 4) & 8);
              const vm = rm === 15 ? pc + 4 : r[rm];
              if (o === 0) { const vd = rd === 15 ? pc + 4 : r[rd]; const res = (vd + vm) >>> 0; if (rd === 15) npc = res & ~1; else r[rd] = res; }
              else if (o === 1) { const vd = rd === 15 ? pc + 4 : r[rd]; this.sub(vd, vm); }
              else if (o === 2) { if (rd === 15) npc = vm & ~1; else r[rd] = vm; }
              else { if (op & 0x80) r[14] = (pc + 2) | 1; npc = vm & ~1; }
            } else { // LDR literal 01001
              const rd = (op >> 8) & 7; r[rd] = m.r32(((pc + 4) & ~3) + (op & 255) * 4);
            }
            break;
          }
          case 9: { const rd = (op >> 8) & 7; r[rd] = m.r32(((pc + 4) & ~3) + (op & 255) * 4); break; }
          case 10: case 11: { // load/store register offset
            const o = (op >> 9) & 7, rm = (op >> 6) & 7, rn = (op >> 3) & 7, rt = op & 7, a = (r[rn] + r[rm]) >>> 0;
            switch (o) {
              case 0: m.w32(a, r[rt]); break; case 1: m.w16(a, r[rt] & 0xFFFF); break; case 2: m.w8(a, r[rt] & 255); break;
              case 3: r[rt] = ((m.r8(a) << 24) >> 24) >>> 0; break; case 4: r[rt] = m.r32(a); break; case 5: r[rt] = m.r16(a); break;
              case 6: r[rt] = m.r8(a); break; case 7: r[rt] = ((m.r16(a) << 16) >> 16) >>> 0; break;
            }
            break;
          }
          case 12: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31) * 4) >>> 0; m.w32(a, r[op & 7]); break; }
          case 13: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31) * 4) >>> 0; r[op & 7] = m.r32(a); break; }
          case 14: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31)) >>> 0; m.w8(a, r[op & 7] & 255); break; }
          case 15: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31)) >>> 0; r[op & 7] = m.r8(a); break; }
          case 16: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31) * 2) >>> 0; m.w16(a, r[op & 7] & 0xFFFF); break; }
          case 17: { const a = (r[(op >> 3) & 7] + ((op >> 6) & 31) * 2) >>> 0; r[op & 7] = m.r16(a); break; }
          case 18: { m.w32((r[13] + (op & 255) * 4) >>> 0, r[(op >> 8) & 7]); break; }
          case 19: { r[(op >> 8) & 7] = m.r32((r[13] + (op & 255) * 4) >>> 0); break; }
          case 20: { r[(op >> 8) & 7] = (((pc + 4) & ~3) + (op & 255) * 4) >>> 0; break; }   // ADR
          case 21: { r[(op >> 8) & 7] = (r[13] + (op & 255) * 4) >>> 0; break; }             // ADD Rd, SP, #imm
          case 22: case 23: { // misc 1011
            if ((op & 0xFF00) === 0xB000) { const imm = (op & 127) * 4; r[13] = (op & 0x80) ? (r[13] - imm) >>> 0 : (r[13] + imm) >>> 0; }
            else if ((op & 0xFF00) === 0xB200) {
              const o = (op >> 6) & 3, rm = (op >> 3) & 7, rd = op & 7, v = r[rm];
              r[rd] = o === 0 ? ((v << 16) >> 16) >>> 0 : o === 1 ? ((v << 24) >> 24) >>> 0 : o === 2 ? v & 0xFFFF : v & 255;
            } else if ((op & 0xFE00) === 0xB400) { // PUSH
              let sp = r[13]; const list = op & 255, lr = (op >> 8) & 1;
              let cnt = lr; for (let i = 0; i < 8; i++) if (list & (1 << i)) cnt++;
              sp = (sp - cnt * 4) >>> 0; r[13] = sp;
              for (let i = 0; i < 8; i++) if (list & (1 << i)) { m.w32(sp, r[i]); sp += 4; }
              if (lr) m.w32(sp, r[14]);
            } else if ((op & 0xFE00) === 0xBC00) { // POP
              let sp = r[13]; const list = op & 255;
              for (let i = 0; i < 8; i++) if (list & (1 << i)) { r[i] = m.r32(sp); sp += 4; }
              if (op & 0x100) { npc = m.r32(sp) & ~1; sp += 4; }
              r[13] = sp >>> 0;
            } else if ((op & 0xFFC0) === 0xBA00) { const v = r[(op >> 3) & 7]; r[op & 7] = (((v & 255) << 24) | (((v >> 8) & 255) << 16) | (((v >> 16) & 255) << 8) | (v >>> 24)) >>> 0; }
            else if ((op & 0xFFC0) === 0xBA40) { const v = r[(op >> 3) & 7]; r[op & 7] = (((v & 0xFF00FF) << 8) | ((v >> 8) & 0xFF00FF)) >>> 0; }
            else if ((op & 0xFFC0) === 0xBAC0) { const v = r[(op >> 3) & 7]; r[op & 7] = ((((v & 255) << 8) | ((v >> 8) & 255)) << 16 >> 16) >>> 0; }
            else if ((op & 0xFFE8) === 0xB660) { /* CPS: interrupts ignored */ }
            else if ((op & 0xFF00) === 0xBE00) { this.err = 'BKPT at ' + pc.toString(16); return 'error'; }
            else if ((op & 0xFF00) === 0xBF00) { /* hints NOP/WFI/WFE/SEV */ }
            else { this.err = 'undefined op ' + op.toString(16) + ' at ' + pc.toString(16); return 'error'; }
            break;
          }
          case 24: { // STMIA
            const rn = (op >> 8) & 7; let a = r[rn];
            for (let i = 0; i < 8; i++) if (op & (1 << i)) { m.w32(a, r[i]); a += 4; }
            r[rn] = a >>> 0; break;
          }
          case 25: { // LDMIA
            const rn = (op >> 8) & 7; let a = r[rn];
            for (let i = 0; i < 8; i++) if (op & (1 << i)) { r[i] = m.r32(a); a += 4; }
            if (!(op & (1 << rn))) r[rn] = a >>> 0; break;
          }
          case 26: case 27: { // Bcond / SVC
            const c = (op >> 8) & 15;
            if (c === 15) { this.err = 'SVC at ' + pc.toString(16); return 'error'; }
            if (c === 14) { this.err = 'UDF at ' + pc.toString(16); return 'error'; }
            if (this.cond(c)) npc = (pc + 4 + (((op & 255) << 24) >> 23)) >>> 0;
            break;
          }
          case 28: { npc = (pc + 4 + (((op & 0x7FF) << 21) >> 20)) >>> 0; break; }
          case 30: { // 32-bit
            const op2 = m.r16(pc + 2);
            npc = pc + 4;
            if ((op2 & 0xD000) === 0xD000) { // BL
              const S = (op >> 10) & 1, J1 = (op2 >> 13) & 1, J2 = (op2 >> 11) & 1;
              const I1 = ~(J1 ^ S) & 1, I2 = ~(J2 ^ S) & 1;
              let off = (S << 24) | (I1 << 23) | (I2 << 22) | ((op & 0x3FF) << 12) | ((op2 & 0x7FF) << 1);
              off = (off << 7) >> 7;
              r[14] = (pc + 4) | 1; npc = (pc + 4 + off) >>> 0;
            } else if ((op & 0xFFF0) === 0xF3E0) { r[(op2 >> 8) & 15] = (op2 & 0xFF) === 8 ? r[13] : 0; }   // MRS
            else if ((op & 0xFFF0) === 0xF380) { if ((op2 & 0xFF) === 8) r[13] = r[op & 15]; }              // MSR
            else if ((op & 0xFFF0) === 0xF3B0) { /* DMB/DSB/ISB */ }
            else { this.err = 'unknown 32-bit op ' + op.toString(16) + ' ' + op2.toString(16) + ' at ' + pc.toString(16); return 'error'; }
            break;
          }
          default: this.err = 'unknown op ' + op.toString(16) + ' at ' + pc.toString(16); return 'error';
        }
        r[15] = npc;
        this.count++;
      }
      return 'count';
    }
  }
  const api = { Mem, Cpu, FLASH, FLASH_SZ, RAM, RAM_SZ, STK, STK_SZ };
  if (typeof module !== 'undefined') module.exports = api; else G.ArmCpu = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
