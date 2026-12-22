/* panelstore.js - where Panel builder panels are kept.
   With Supabase (sb.js signed in): table panel_requests (data.kind = 'builder') + .elf files in bucket simulator/requests/<id>/,
   shared with the team. Without Supabase (offline copy): this browser only (localStorage + IndexedDB). */
(function () {
  'use strict';
  const online = () => !!(globalThis.SB && SB.client);
  const LKEY = 'rs2_builder_panels';
  const lget = () => { try { return JSON.parse(localStorage.getItem(LKEY) || '{}'); } catch (e) { return {}; } };
  const lset = o => { try { localStorage.setItem(LKEY, JSON.stringify(o)); } catch (e) { } };
  const IDB = {
    open() { return new Promise((res, rej) => { try { const r = indexedDB.open('rs2_builder', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }); },
    async op(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('f', mode), st = tx.objectStore('f'), r = fn(st); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }); },
    get(k) { return this.op('readonly', st => st.get(k)); }, put(k, v) { return this.op('readwrite', st => st.put(v, k)); },
  };
  const newId = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const Store = {
    online,
    where: () => online() ? 'Team Supabase (shared with every signed-in team member)' : 'This browser only (offline copy)',
    newId,
    async list() {
      if (online()) return (await SB.db.list()).filter(r => r.d && r.d.kind === 'builder').map(r => ({ id: r.id, d: r.d }));
      return Object.entries(lget()).map(([id, d]) => ({ id, d })).sort((a, b) => String(b.d.updated || '').localeCompare(String(a.d.updated || '')));
    },
    async get(id) {
      if (online()) return SB.db.get(id);
      return lget()[id] || null;
    },
    async save(id, d) {
      d.kind = 'builder'; d.updated = new Date().toISOString();
      if (online()) { await SB.db.save(id, d); return; }
      const all = lget(); all[id] = d; lset(all);
    },
    /* store a firmware file; returns the meta to keep in the panel data */
    async putElf(id, which, file) {
      if (online()) { const a = await SB.assets.upload(file, id + '/fw_' + which); return { name: file.name, size: file.size, path: a.id, at: new Date().toISOString() }; }
      const key = `${id}_${which}`; await IDB.put(key, await file.arrayBuffer()); return { name: file.name, size: file.size, local: key, at: new Date().toISOString() };
    },
    async getElf(meta) {
      if (!meta) return null;
      if (meta.path) { if (!online()) throw new Error('this panel\'s firmware is in the team Supabase: sign in to use it'); return SB.download(meta.path); }
      if (meta.local) { const b = await IDB.get(meta.local); if (!b) throw new Error('firmware file not found in this browser'); return b; }
      return null;
    },
  };
  globalThis.PanelStore = Store;
})();
