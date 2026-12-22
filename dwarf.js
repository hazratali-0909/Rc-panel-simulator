/* dwarf.js - reads global variable layout (name, address, type) from an STM32 .elf with debug info (DWARF 2-5).
   Used by the Debug tab and to find sys.Issue / sys.Scenario offsets in any uploaded firmware. Runs in the browser only;
   the file never leaves this computer. */
(function (G) {
  'use strict';
  const T = { array: 0x01, enum: 0x04, member: 0x0d, pointer: 0x0f, struct: 0x13, typedef: 0x16, union: 0x17, subrange: 0x21, base: 0x24, cnst: 0x26, variable: 0x34, volatile: 0x35, atomic: 0x47, restrict: 0x37 };
  const AT = { name: 0x03, byte_size: 0x0b, upper_bound: 0x2f, count: 0x37, data_member_location: 0x38, encoding: 0x3e, type: 0x49, specification: 0x47 };
  /* hide modem / storage / RTOS / HAL internals: the Debug tab shows control logic only */
  const HIDE = /^(_|x[A-Z]|ux|px|ul[A-Z]|h(adc|i2c|spi|tim|uart|hcd|usart|dma|iwdg|rtc|crc)\d*$|ADS|AT_|MQTT|mqtt|QUECTEL|quectel|lte_|lfs|b64|bt_|os_|ev_|cmd_|ack_|Rx|Tx|UART|module_buff|detected_|net_type|carrier|cme|g_spi|g_storage|g_usb|i2c|ds3231|errbuf|errno|Fat|fat|Files|Fsid|sp_file|SEGGER|Kernel|SystemCoreClock|mHandlers|ModbusH|numberHandlers|usb|_usb|mount|umount|inquiry|disk|publish|pub_|flush|data_|acquired|last_rx|last_sub|last_publish|machine_serial|cfg$|dropped|at_success|is_mounted|is_disconnected|boot_status|quectel|reciev|recv|resp|uwTick|idle|Idle|heap|Heap|sbrk|impure|malloc|stdio|sf$|sglue|counter$|idx$|tusb|tuh|msch|s_|up_|last_good|signal|sim_|modem|telemetry|update_|req_state|rx_|u2_|tx_|sub$|sub_|uart|reg_stat|startup|ads_|raw_on)|(Handle|_attributes|Mutex|Semaphore|Queue|_buf|Buffer|_mtx|_q|_qdef)$/;

  function sections(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    if (dv.getUint32(0, false) !== 0x7f454c46) throw new Error('not an ELF file');
    const shoff = dv.getUint32(32, true), shent = dv.getUint16(46, true), shnum = dv.getUint16(48, true), shstr = dv.getUint16(50, true);
    const sh = []; for (let i = 0; i < shnum; i++) { const o = shoff + i * shent; sh.push({ nm: dv.getUint32(o, true), type: dv.getUint32(o + 4, true), off: dv.getUint32(o + 16, true), size: dv.getUint32(o + 20, true), link: dv.getUint32(o + 24, true) }); }
    const so = sh[shstr].off, out = {};
    for (const s of sh) { let e = so + s.nm, n = ''; while (u8[e]) n += String.fromCharCode(u8[e++]); s.name = n; out[n] = s; }
    out._list = sh; return out;
  }
  function objSyms(buf, S) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf), syms = {};
    const st = S._list.find(s => s.type === 2); if (!st) return syms;
    const str = S._list[st.link];
    for (let p = st.off; p < st.off + st.size; p += 16) {
      const nm = dv.getUint32(p, true), val = dv.getUint32(p + 4, true), typ = u8[p + 12] & 15;
      if (!nm || typ !== 1) continue;
      let e = str.off + nm, s = ''; while (u8[e]) s += String.fromCharCode(u8[e++]);
      if (!(s in syms)) syms[s] = val;
    }
    return syms;
  }

  function parse(buf) {
    const S = sections(buf), info = S['.debug_info'], abbr = S['.debug_abbrev'];
    if (!info || !abbr || !info.size) return null;
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    const strAt = o => { let s = ''; while (u8[o]) s += String.fromCharCode(u8[o++]); return s; };
    const strp = S['.debug_str'], lstr = S['.debug_line_str'], stroff = S['.debug_str_offsets'];
    let p = 0;
    const uleb = () => { let r = 0, sh = 0, b; do { b = u8[p++]; r += (b & 0x7f) * 2 ** sh; sh += 7; } while (b & 0x80); return r; };
    const sleb = () => { let r = 0, sh = 0, b; do { b = u8[p++]; r += (b & 0x7f) * 2 ** sh; sh += 7; } while (b & 0x80); if (b & 0x40) r -= 2 ** sh; return r; };
    const abCache = {};
    function abbrevs(off) {
      if (abCache[off]) return abCache[off];
      const m = {}, save = p; p = abbr.off + off;
      for (;;) {
        const code = uleb(); if (!code) break;
        const tag = uleb(), kids = u8[p++], at = [];
        for (;;) { const a = uleb(), f = uleb(); if (!a && !f) break; at.push([a, f, f === 0x21 ? sleb() : 0]); }
        m[code] = { tag, kids, at };
      }
      p = save; return (abCache[off] = m);
    }
    const dies = new Map(), end = info.off + info.size;
    p = info.off;
    while (p < end) {
      const cuStart = p, len = dv.getUint32(p, true); p += 4;
      if (len === 0xffffffff) throw new Error('64-bit DWARF is not supported');
      const cuEnd = p + len, ver = dv.getUint16(p, true); p += 2;
      let aoff, asz;
      if (ver >= 5) { const ut = u8[p++]; asz = u8[p++]; aoff = dv.getUint32(p, true); p += 4; if (ut === 2 || ut === 6) p += 12; else if (ut === 4 || ut === 5) p += 8; }
      else { aoff = dv.getUint32(p, true); p += 4; asz = u8[p++]; }
      const A = abbrevs(aoff), stack = []; let strBase = 8;
      while (p < cuEnd) {
        const off = p - info.off, code = uleb();
        if (!code) { stack.pop(); continue; }
        const ab = A[code]; if (!ab) { p = cuEnd; break; }
        const d = { tag: ab.tag, a: {}, kids: [] };
        for (const [at, f0, ic] of ab.at) {
          let f = f0, v;
          if (f === 0x16) f = uleb();
          switch (f) {
            case 0x01: v = asz === 4 ? dv.getUint32(p, true) : 0; p += asz; break;
            case 0x03: v = null; p += 2 + dv.getUint16(p, true); break;
            case 0x04: v = null; p += 4 + dv.getUint32(p, true); break;
            case 0x05: v = dv.getUint16(p, true); p += 2; break;
            case 0x06: v = dv.getUint32(p, true); p += 4; break;
            case 0x07: v = dv.getUint32(p, true); p += 8; break;
            case 0x08: v = strAt(p); while (u8[p]) p++; p++; break;
            case 0x09: case 0x18: { const n = uleb(); v = u8.slice(p, p + n); p += n; break; }
            case 0x0a: { const n = u8[p++]; v = u8.slice(p, p + n); p += n; break; }
            case 0x0b: case 0x0c: case 0x11: v = u8[p++]; if (f === 0x11) v += cuStart - info.off; break;
            case 0x0d: v = sleb(); break;
            case 0x0e: case 0x1f: { const o = dv.getUint32(p, true); p += 4; const s = f === 0x0e ? strp : lstr; v = s ? strAt(s.off + o) : ''; break; }
            case 0x0f: v = uleb(); break;
            case 0x10: v = dv.getUint32(p, true); p += 4; break;
            case 0x12: v = dv.getUint16(p, true) + cuStart - info.off; p += 2; break;
            case 0x13: v = dv.getUint32(p, true) + cuStart - info.off; p += 4; break;
            case 0x14: v = dv.getUint32(p, true) + cuStart - info.off; p += 8; break;
            case 0x15: v = uleb() + cuStart - info.off; break;
            case 0x17: case 0x1c: case 0x1d: case 0x1f20: case 0x1f21: v = dv.getUint32(p, true); p += 4; break;
            case 0x19: v = 1; break;
            case 0x1a: case 0x1f02: { const i = uleb(); v = stroff && strp ? strAt(strp.off + dv.getUint32(stroff.off + strBase + 4 * i, true)) : ''; break; }
            case 0x25: case 0x26: case 0x27: case 0x28: { const n = f - 0x24, i = n === 1 ? u8[p] : n === 2 ? dv.getUint16(p, true) : n === 3 ? (u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16) : dv.getUint32(p, true); p += n; v = stroff && strp ? strAt(strp.off + dv.getUint32(stroff.off + strBase + 4 * i, true)) : ''; break; }
            case 0x1b: case 0x22: case 0x23: case 0x1f01: v = uleb(); break;
            case 0x29: v = u8[p]; p += 1; break; case 0x2a: v = 0; p += 2; break; case 0x2b: v = 0; p += 3; break; case 0x2c: v = 0; p += 4; break;
            case 0x1e: v = null; p += 16; break;
            case 0x20: case 0x24: v = null; p += 8; break;
            case 0x21: v = ic; break;
            default: throw new Error('DWARF form 0x' + f.toString(16) + ' not supported');
          }
          if (at === 0x72) strBase = v;               // DW_AT_str_offsets_base
          d.a[at] = v;
        }
        dies.set(off, d);
        if (stack.length) stack[stack.length - 1].kids.push(d);
        if (ab.kids) stack.push(d);
      }
      p = cuEnd;
    }
    return dies;
  }

  function layout(buf) {
    const dies = parse(buf); if (!dies) return null;
    const S = sections(buf), syms = objSyms(buf, S);
    const ty = d => (d && d.a[AT.type] !== undefined ? dies.get(d.a[AT.type]) : null);
    const strip = d => { let n = 0; while (d && (d.tag === T.typedef || d.tag === T.volatile || d.tag === T.cnst || d.tag === T.atomic || d.tag === T.restrict) && n++ < 20) { if (d.a[AT.type] === undefined) return null; d = ty(d); } return d; };
    const kind = d => {
      const b = strip(d); if (!b) return null;
      if (b.tag === T.base) { const sz = b.a[AT.byte_size], enc = b.a[AT.encoding]; if (enc === 4) return sz === 4 ? 'f32' : 'f64'; return (enc === 5 || enc === 6 ? 'i' : 'u') + sz * 8; }
      if (b.tag === T.enum) return 'u' + (b.a[AT.byte_size] || 1) * 8;
      if (b.tag === T.pointer) return 'ptr';
      return null;
    };
    const count = b => { for (const c of b.kids) if (c.tag === T.subrange) return c.a[AT.count] !== undefined ? c.a[AT.count] : c.a[AT.upper_bound] !== undefined ? c.a[AT.upper_bound] + 1 : 0; return 0; };
    const size = d => { const b = strip(d); if (!b) return 0; if (b.a[AT.byte_size] !== undefined) return b.a[AT.byte_size]; if (b.tag === T.array) return count(b) * size(ty(b)); return 0; };
    const memOff = m => { const v = m.a[AT.data_member_location]; if (typeof v === 'number') return v; if (v && v[0] === 0x23) { let r = 0, sh = 0, i = 1, b; do { b = v[i++]; r += (b & 0x7f) * 2 ** sh; sh += 7; } while (b & 0x80); return r; } return null; };
    function expand(d, base, name, out, depth) {
      const b = strip(d);
      if (!b || depth > 4 || out.length > 600) return;
      if (b.tag === T.struct) {
        for (const m of b.kids) { if (m.tag !== T.member) continue; const o = memOff(m); if (o === null) continue; expand(ty(m), base + o, name + '.' + (m.a[AT.name] || '?'), out, depth + 1); }
      } else if (b.tag === T.array) {
        const el = ty(b), n = count(b), sz = size(el); if (!sz) return;
        for (let i = 0; i < Math.min(n, 64); i++) expand(el, base + i * sz, `${name}[${i}]`, out, depth + 1);
      } else { const k = kind(d); if (k) out.push([name, base, k]); }
    }
    const res = {};
    for (const d of dies.values()) {
      if (d.tag !== T.variable || !d.a[AT.name]) continue;
      const nm = d.a[AT.name]; if (!(nm in syms) || nm in res || d.a[AT.type] === undefined) continue;
      const a = syms[nm]; if (!(a >= 0x20000000 && a < 0x20009000)) continue;
      const out = []; expand(ty(d), a, nm, out, 0); if (out.length) res[nm] = out;
    }
    return res;
  }
  /* keep sys, ModbusDATA and the control-logic globals; drop modem / storage / RTOS / HAL internals */
  function filterVars(v) {
    const o = {}; if (!v) return o;
    for (const [k, list] of Object.entries(v)) if (k === 'sys' || k === 'ModbusDATA' || (!HIDE.test(k) && list.length <= 24)) o[k] = list;
    return o;
  }
  const api = { layout, filterVars, sections };
  if (typeof module !== 'undefined') module.exports = api; else G.Dwarf = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
