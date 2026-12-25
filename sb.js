/* sb.js - Supabase login + private firmware download + shared panel requests.
   Loaded before app.js. The simulator code itself is unchanged: app.js asks SB for the fw_*.json files. */
(function () {
  'use strict';
  const C = globalThis.SIM_CONFIG || {};
  const configured = C.SUPABASE_URL && !/YOUR-PROJECT/.test(C.SUPABASE_URL) && C.SUPABASE_ANON_KEY && !/YOUR-ANON/.test(C.SUPABASE_ANON_KEY);
  const client = configured && globalThis.supabase ? globalThis.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
  const BUCKET = C.BUCKET || 'simulator';
  let readyResolve; const ready = new Promise(r => readyResolve = r);
  let user = null;

  const css = `#sbLogin{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.92);font:15px system-ui,sans-serif}
  #sbLogin .box{background:#fff;color:#111;border-radius:14px;padding:24px;width:min(360px,92vw);box-shadow:0 10px 40px #0006}
  #sbLogin h2{margin:0 0 4px;font-size:20px}#sbLogin p{margin:0 0 14px;color:#555;font-size:13px}
  #sbLogin input{width:100%;box-sizing:border-box;padding:11px;margin:6px 0;border:1px solid #ccd;border-radius:8px;font-size:15px}
  #sbLogin button{width:100%;padding:12px;margin-top:8px;border:0;border-radius:8px;background:#1d5bbf;color:#fff;font-size:15px;cursor:pointer}
  #sbLogin .err{color:#b91c1c;font-size:13px;min-height:18px;margin-top:6px}
  #sbUser{position:fixed;right:10px;top:8px;z-index:60;font:12px system-ui;color:#cbd5e1}#sbUser a{color:#93c5fd;cursor:pointer;margin-left:6px}`;
  function addCss() { if (document.getElementById('sbCss')) return; const s = document.createElement('style'); s.id = 'sbCss'; s.textContent = css; document.head.appendChild(s); }
  function showLogin(msg) {
    addCss(); let d = document.getElementById('sbLogin');
    if (!d) {
      d = document.createElement('div'); d.id = 'sbLogin';
      d.innerHTML = `<form class="box"><h2>RC Panel Simulator</h2><p>Sign in with your team account. Firmware files are only sent to team members.</p>
        <input id="sbEmail" type="email" autocomplete="username" placeholder="Email" required><input id="sbPass" type="password" autocomplete="current-password" placeholder="Password" required>
        <button type="submit" id="sbGo">Sign in</button><div class="err" id="sbErr"></div></form>`;
      document.body.appendChild(d);
      d.querySelector('form').onsubmit = async e => {
        e.preventDefault(); const b = document.getElementById('sbGo'); b.disabled = true; b.textContent = 'Signing in…';
        const { data, error } = await client.auth.signInWithPassword({ email: document.getElementById('sbEmail').value.trim(), password: document.getElementById('sbPass').value });
        b.disabled = false; b.textContent = 'Sign in';
        if (error) { document.getElementById('sbErr').textContent = error.message; return; }
        signedIn(data.user);
      };
    }
    document.getElementById('sbErr').textContent = msg || '';
    d.style.display = 'flex';
  }
  function signedIn(u) {
    user = u; const d = document.getElementById('sbLogin'); if (d) d.style.display = 'none';
    addCss(); let t = document.getElementById('sbUser');
    if (!t) { t = document.createElement('div'); t.id = 'sbUser'; document.body.appendChild(t); }
    t.innerHTML = `${u.email.replace(/[<>&]/g, '')}<a id="sbOut">Sign out</a>`;
    document.getElementById('sbOut').onclick = async () => { await client.auth.signOut(); location.reload(); };
    readyResolve(u);
  }
  async function start() {
    if (!client) {
      addCss(); const d = document.createElement('div'); d.id = 'sbLogin';
      d.innerHTML = `<div class="box"><h2>Setup needed</h2><p>Supabase is not configured. Put your project URL and anon key in <b>config.js</b> (see rc-panel-simulator-app-notes.md).</p></div>`;
      document.body.appendChild(d); return;
    }
    const { data } = await client.auth.getSession();
    if (data && data.session) signedIn(data.session.user); else showLogin();
    client.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_OUT') showLogin(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  /* firmware images live in the private bucket (fw/<name>); everything else comes from GitHub Pages */
  const isPrivate = name => /^fw_.*\.json$/.test(name);
  async function getJson(name) {
    await ready;
    const { data, error } = await client.storage.from(BUCKET).download('fw/' + name);
    if (error) {
      const m = String(error.message || error);
      /* Supabase answers "not found" also when the rules do not allow reading: check the team list first */
      try { const { data: role, error: e2 } = await client.rpc('sim_role'); if (!e2 && !role) throw new Error(`${user ? user.email : 'this login'} is not in the team table: ask the admin to add it (Supabase → SQL Editor → insert into public.team …)`); } catch (e) { if (/team table/.test(e.message)) throw e; }
      throw new Error(`${name}: ${/not.?found|404/i.test(m) ? 'not in Supabase bucket "' + BUCKET + '/fw/" (upload it, see README)' : /row-level|denied|403|unauthor/i.test(m) ? 'your email is not in the team table (ask the admin)' : m}`);
    }
    return JSON.parse(await data.text());
  }

  /* shared "new panel" requests: table panel_requests + files in bucket folder requests/ */
  const db = {
    async get(id) { await ready; const { data, error } = await client.from('panel_requests').select('id,data').eq('id', id).maybeSingle(); if (error) throw error; return data ? data.data : null; },
    async list() { await ready; const { data, error } = await client.from('panel_requests').select('id,data,updated_at,updated_by').order('updated_at', { ascending: false }); if (error) throw error; return data.map(r => ({ id: r.id, d: r.data })); },
    async save(id, doc) { await ready; const { error } = await client.from('panel_requests').upsert({ id, data: doc, updated_at: new Date().toISOString(), updated_by: user && user.email }); if (error) throw error; },
    subscribe(cb) { return client.channel('panel_requests').on('postgres_changes', { event: '*', schema: 'public', table: 'panel_requests' }, () => cb()).subscribe(); },
  };
  async function download(path) {
    await ready; const { data, error } = await client.storage.from(BUCKET).download(path);
    if (error) throw new Error(path.split('/').pop() + ': ' + (error.message || error)); return await data.arrayBuffer();
  }
  const assets = {
    async upload(f, reqId) {
      await ready; const path = `requests/${reqId || 'misc'}/${Date.now().toString(36)}_${f.name.replace(/[^\w.\-]+/g, '_')}`;
      const body = typeof Blob !== 'undefined' && f instanceof Blob ? await f.arrayBuffer() : f;
      const { error } = await client.storage.from(BUCKET).upload(path, body, { contentType: f.type || 'application/octet-stream', upsert: false });
      if (error) throw error; return { id: path, sizeBytes: f.size, contentType: f.type };
    },
  };
  globalThis.SB = { client, ready, isPrivate, getJson, db, assets, download, get user() { return user; } };

  /* installable app (phone home screen / desktop) */
  if ('serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { }));
})();
