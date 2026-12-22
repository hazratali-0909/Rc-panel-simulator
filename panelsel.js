/* panelsel.js - panel menu in the header + the "which panel" chooser shown once per browser session on the start page. */
{
  const here = (globalThis.PANEL && globalThis.PANEL.page) || 'index.html';
  const ss = { get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { } } };
  const go = page => { ss.set('rs2_panel_chosen', '1'); if (page !== here) location.href = page; else document.getElementById('chooser').classList.add('hidden'); };
  const sel = document.getElementById('panelSel');
  if (sel) { sel.value = here; sel.onchange = () => go(sel.value); }
  const ch = document.getElementById('chooser');
  if (ch) {
    ch.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    if (here === 'index.html' && !ss.get('rs2_panel_chosen')) { ch.classList.remove('hidden'); const b = ch.querySelector('button'); if (b) b.focus(); }
    else ss.set('rs2_panel_chosen', '1');
  }
}
