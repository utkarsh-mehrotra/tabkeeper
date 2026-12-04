import * as C from './core.js';
const $ = s => document.querySelector(s);
const THEMES = { system: '◐ System', light: '☀ Light', dark: '☾ Dark' };
let theme;
const setTheme = t => {
  if (!THEMES[t]) t = 'system';
  theme = t;
  t === 'system' ? delete document.documentElement.dataset.theme : document.documentElement.dataset.theme = t;
  $('#theme').textContent = THEMES[t]; $('#theme').setAttribute('aria-label', `Theme: ${t}. Click to change`);
  try { localStorage.tkTheme = t; } catch {}
};
setTheme(localStorage.tkTheme);
$('#theme').onclick = () => { const k = Object.keys(THEMES); setTheme(k[(k.indexOf(theme) + 1) % k.length]); };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fav = u => `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(u)}&size=16`;
const COLORS = { grey: '#9aa0a6', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#9334e6', cyan: '#007b83', orange: '#e8710a' };
const ago = t => { const m = (Date.now() - t) / 6e4 | 0; return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? (m / 60 | 0) + 'h ago' : new Date(t).toLocaleDateString(); };
let view = location.hash.slice(1) || 'tabs', query = '', open = new Set(), picked = new Set();
const fmtSel = (id = 'fmt') => `<select id="${id}"><option value="links">Links</option><option value="md">Markdown</option><option value="csv">CSV</option><option value="json">JSON</option></select>`;
const copy = async text => { await navigator.clipboard.writeText(text); toast('Copied'); };
function toast(m, act) {
  const d = document.createElement('div'); d.textContent = m + ' ';
  d.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#202124;color:#fff;padding:10px 18px;border-radius:24px;z-index:9;display:flex;gap:12px;align-items:center;box-shadow:0 4px 16px #0006';
  if (act) { const b = document.createElement('button'); b.textContent = act.label; b.style.cssText = 'border:0;background:none;color:#8ab4f8;font-weight:600;padding:0'; b.onclick = async () => { d.remove(); await act.fn(); }; d.append(b); }
  document.body.append(d); setTimeout(() => d.remove(), act ? 9000 : 1800);
}
// Modal confirm/prompt/choice. Resolves to the input/selected value (or true) on OK, null (or false) on cancel/Esc.
// options: [{value,label}] renders a select instead of an input.
function ask(message, { input, options, ok = 'OK', danger } = {}) {
  let d = $('#ask');
  const has = input != null || !!options;
  if (d?.open) return Promise.resolve(has ? null : false); // one dialog at a time: treat overlapping asks as cancelled
  if (!d) { d = document.createElement('dialog'); d.id = 'ask'; document.body.append(d); }
  const field = options ? `<select name="v">${options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>` : has ? `<input name="v" value="${esc(input)}">` : '';
  d.innerHTML = `<form method="dialog"><p>${esc(message)}</p>${field}
    <div class="bar"><span class="sp"></span><button type="button" id="askNo">Cancel</button><button value="ok" class="${danger ? 'danger' : 'pri'}">${esc(ok)}</button></div></form>`;
  return new Promise(r => {
    d.returnValue = '';
    d.onclose = () => r(d.returnValue === 'ok' ? (has ? d.querySelector('[name=v]').value : true) : (has ? null : false));
    $('#askNo').onclick = () => d.close();
    d.showModal();
    const f = danger ? $('#askNo') : d.querySelector('[name=v]') || d.querySelector('[value=ok]'); f.focus(); f.select?.();
  });
}
async function doClose(ids) {
  if (!ids.length) return;
  if (ids.length > (await C.settings()).confirmOver && !(await ask(`Close ${ids.length} tabs?`, { ok: 'Close', danger: true }))) return;
  const n = await C.closeTabs(ids); picked.clear();
  toast(`Closed ${n} tab${n > 1 ? 's' : ''}.`, { label: 'Undo', fn: async () => { toast(`Restored ${await C.undoClose()} tabs`); } });
}
const P0 = { group: 'window', sort: 'default', stale: false, ssort: 'new', stag: '' };
const P = (() => { try { return { ...P0, ...JSON.parse(localStorage.tkPrefs) }; } catch { return { ...P0 }; } })();
const setP = (k, v) => { P[k] = v; try { localStorage.tkPrefs = JSON.stringify(P); } catch {} render(); };
const opt = (o, cur) => Object.entries(o).map(([k, v]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
const added = (n, total) => toast(`Added ${n} tab${n === 1 ? '' : 's'}${total > n ? `, ${total - n} already there` : ''}`);
const STALE_MS = 7 * 864e5;
const dl = (name, text, type = 'application/json') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); };

async function liveTabs() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  return wins.map(w => ({ id: w.id, tabs: w.tabs.filter(t => C.savable(t.url)) })).filter(w => w.tabs.length);
}
const tabRow = (t, extra = '') => `<div class="tab" ${extra}><a href="${esc(t.url)}" data-open="${esc(t.url)}"><img src="${fav(t.url)}"> ${esc(t.title || t.url)}<small>${esc(new URL(t.url, 'http://x').hostname)}</small></a></div>`;

async function renderSearch() {
  const m = C.matcher(query), out = [];
  for (const w of await liveTabs()) for (const t of w.tabs) if (m(t)) out.push({ ...t, src: 'Open tab', tabId: t.id });
  for (const s of await C.sessions()) for (const t of C.flat(s).map(t => ({ ...t, tags: s.tags }))) if (m(t)) out.push({ ...t, src: (s.auto ? 'History · ' : 'Session · ') + s.name });
  $('#app').innerHTML = `<div class="bar"><b>${out.length} results</b><span class="sp"></span>${fmtSel()}<button id="cp">Copy</button><button id="op">Open all</button></div>` +
    (out.slice(0, 500).map(t => `<div class="tab"><a href="${esc(t.url)}" data-open="${esc(t.url)}" ${t.tabId ? `data-tab="${t.tabId}"` : ''}><img src="${fav(t.url)}"> ${esc(t.title || t.url)}<small>${esc(t.src)}</small></a></div>`).join('') || '<div class="empty">No matches</div>');
  $('#cp').onclick = () => copy(C.format(out, $('#fmt').value));
  $('#op').onclick = async () => (await ask(`Open ${out.length} tabs?`, { ok: 'Open' })) && out.forEach(t => chrome.tabs.create({ url: t.url, active: false }));
}

const hl = (s, m) => { s = esc(s); return m ? s.replace(m, x => `<mark>${x}</mark>`) : s; };
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '') || new URL(u).protocol; } catch { return u; } };
const SORTS = { default: null, recent: (a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0), stalest: (a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0), title: (a, b) => (a.title || '').localeCompare(b.title || ''), domain: (a, b) => hostOf(a.url).localeCompare(hostOf(b.url)) };
let lastIdx = null;
async function renderTabs() {
  const wins = await liveTabs(), total = wins.reduce((n, w) => n + w.tabs.length, 0), undoN = await C.closedCount();
  const pred = query.trim() ? C.matcher(query) : () => true;
  const terms = [...query.replace(/(^|\s)-("[^"]+"|\S+)/g, ' ').replace(/\b(url|title|tag):/g, '').matchAll(/"([^"]+)"|(\S+)/g)].map(m => m[1] || m[2]).filter(Boolean);
  const re = terms.length ? new RegExp(terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'ig') : null;
  const keep = t => pred(t) && (!P.stale || Date.now() - (t.lastAccessed || Date.now()) > STALE_MS);
  const sortFn = SORTS[P.sort], srt = ts => sortFn ? [...ts].sort(sortFn) : ts;
  let secs;
  if (P.group === 'domain') {
    const m = new Map();
    wins.flatMap(w => w.tabs).filter(keep).forEach(t => { const h = hostOf(t.url); (m.get(h) || m.set(h, []).get(h)).push(t); });
    secs = [...m].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([h, ts]) => ({ label: h, tabs: srt(ts) }));
  } else secs = wins.map((w, i) => ({ label: `Window ${i + 1}`, tabs: srt(w.tabs.filter(keep)) })).filter(x => x.tabs.length);
  const shown = secs.flatMap(x => x.tabs), ids = new Set(wins.flatMap(w => w.tabs.map(t => t.id)));
  picked.forEach(id => ids.has(id) || picked.delete(id));
  const nSel = shown.filter(t => picked.has(t.id)).length, allSel = shown.length && nSel === shown.length;
  window.__shown = shown; window.__secs = secs;
  const filtering = query.trim() || P.stale;
  $('#app').innerHTML = `<div class="top"><h2>${filtering ? `${shown.length} of ${total} tabs` : 'This browser'}</h2><small>${total} tabs in ${wins.length} window${wins.length > 1 ? 's' : ''}</small>
    <div class="bar"><label style="margin:0"><input type="checkbox" id="all" ${allSel ? 'checked' : ''}> Select all${filtering ? ' shown' : ''}</label><span class="sp"></span>
    <select id="grp" title="Group by">${opt({ window: 'Group: Window', domain: 'Group: Domain' }, P.group)}</select>
    <select id="srt" title="Sort by">${opt({ default: 'Sort: Browser order', recent: 'Sort: Recently used', stalest: 'Sort: Least recently used', title: 'Sort: Title', domain: 'Sort: Domain' }, P.sort)}</select>
    <label style="margin:0"><input type="checkbox" id="stale" ${P.stale ? 'checked' : ''}> Stale ≥ 7d</label></div>
    <div class="bar">${nSel ? `<div class="selbar"><b>${nSel} selected</b><button class="danger" id="closeSel">Close ${nSel} tab${nSel > 1 ? 's' : ''}</button><button id="saveSel">Save</button><button id="cpSel">Copy</button><button id="clr">Clear</button></div>` : ''}<span class="sp"></span>
    ${undoN ? `<button id="undo">↶ Undo last close</button>` : ''}<button id="dupes">Close duplicates</button><button class="pri" id="save">Save session</button></div></div>` +
    (secs.map((x, i) => `<div class="win"><input type="checkbox" data-grp="${i}" ${x.tabs.every(t => picked.has(t.id)) ? 'checked' : ''}>${esc(x.label)}<small>${x.tabs.length} tabs</small><span class="sp"></span><button data-grpclose="${i}" title="Close all in this section">Close all</button></div>` +
      x.tabs.map(t => `<div class="tab ${picked.has(t.id) ? 'on' : ''}"><input type="checkbox" data-pick="${t.id}" ${picked.has(t.id) ? 'checked' : ''}><a href="#" data-tab="${t.id}" data-win="${t.windowId}"><img src="${fav(t.url)}"> ${t.pinned ? '<span class="pin">📌</span> ' : ''}${t.audible ? '🔊 ' : ''}${t.discarded ? '💤 ' : ''}${hl(t.title || t.url, re)}<small>${hl(new URL(t.url).host + new URL(t.url).pathname.slice(0, 40), re)}</small></a><small class="age">${t.lastAccessed ? ago(t.lastAccessed) : ''}</small><button class="x" data-close="${t.id}" title="Close tab">✕</button></div>`).join('')).join('') || '<div class="empty">No tabs match</div>');
  const pickedTabs = () => shown.filter(t => picked.has(t.id));
  $('#all').onchange = e => { shown.forEach(t => e.target.checked ? picked.add(t.id) : picked.delete(t.id)); renderTabs(); };
  $('#grp').onchange = e => setP('group', e.target.value);
  $('#srt').onchange = e => setP('sort', e.target.value);
  $('#stale').onchange = e => setP('stale', e.target.checked);
  $('#save').onclick = async () => { await C.saveSession(); toast('Session saved'); renderSide(); };
  $('#dupes').onclick = async () => { const n = await C.closeDuplicates(); toast(`Closed ${n} duplicates.`, n && { label: 'Undo', fn: async () => toast(`Restored ${await C.undoClose()} tabs`) }); };
  if (undoN) $('#undo').onclick = async () => { toast(`Restored ${await C.undoClose()} tabs`); };
  if (nSel) {
    $('#closeSel').onclick = () => doClose(pickedTabs().map(t => t.id));
    $('#saveSel').onclick = async () => { await C.saveSession({ name: 'Selection ' + new Date().toLocaleString(), tabIds: pickedTabs().map(t => t.id) }); toast('Saved'); renderSide(); };
    $('#cpSel').onclick = () => copy(C.format(pickedTabs(), 'md'));
    $('#clr').onclick = () => { picked.clear(); renderTabs(); };
  }
}
async function renderSide() {
  const wins = await liveTabs(), n = wins.reduce((a, w) => a + w.tabs.length, 0), all = await C.sessions();
  const item = (v, t, sub) => `<button class="nav ${view === v ? 'on' : ''}" data-v="${v}"><b>${t}</b><small>${sub}</small></button>`;
  $('#side').innerHTML = `<h6>TABS</h6>${item('tabs', 'This browser', n + ' tabs')}<h6>LIBRARY</h6>${item('sessions', 'Sessions', all.filter(s => !s.auto).length + ' saved')}${item('history', 'History', all.filter(s => s.auto).length + ' snapshots')}<h6>MORE</h6>${item('import', 'Import', 'URLs or backup')}${item('settings', 'Settings', 'Backup, auto-save')}`;
}
async function renderSessions(auto) {
  if (!auto) renderRail();
  const all = (await C.sessions()).filter(s => !!s.auto === auto);
  // saved view: starred first, then the chosen sort; optional tag filter
  const SS = { new: (a, b) => b.created - a.created, old: (a, b) => a.created - b.created, name: (a, b) => a.name.localeCompare(b.name), tabs: (a, b) => C.flat(b).length - C.flat(a).length };
  const tags = [...new Set(all.flatMap(s => s.tags || []).concat(P.stag || []))].sort();
  const list = auto ? all : all.filter(s => !P.stag || (s.tags || []).includes(P.stag)).sort((a, b) => !!b.starred - !!a.starred || (SS[P.ssort] || SS.new)(a, b));
  $('#app').innerHTML = (auto ? '<p><small>Automatic snapshots — use these to recover after a crash or restart.</small></p>' :
    `<div class="top"><h2>Sessions</h2><small>${P.stag ? `${list.length} of ${all.length}` : all.length} saved</small><div class="bar"><span class="sp"></span>
    <select id="ssort" title="Sort by" aria-label="Sort sessions">${opt({ new: 'Sort: Newest', old: 'Sort: Oldest', name: 'Sort: Name', tabs: 'Sort: Most tabs' }, P.ssort)}</select>
    <select id="stag" title="Filter by tag" aria-label="Filter by tag"><option value="">All tags</option>${tags.map(t => `<option value="${esc(t)}" ${t === P.stag ? 'selected' : ''}>#${esc(t)}</option>`).join('')}</select></div></div>`) +
    (list.map(s => {
      // saved sessions start expanded (`open` = collapsed); history snapshots start collapsed (`open` = expanded)
      const tabs = C.flat(s), isOpen = auto ? open.has(s.id) : !open.has(s.id), live = s.track != null, edit = !auto && !live; // live sessions get overwritten by sync
      const heads = s.windows.length > 1 || s.windows.some(w => w.name);
      return `<div class="card" data-id="${esc(s.id)}"${live ? ' data-live' : ''}><div class="h">${auto ? '' : `<button class="star" data-act="star" aria-pressed="${!!s.starred}" aria-label="Star">${s.starred ? '★' : '☆'}</button>`}
      <span class="nm"><b data-toggle>${esc(s.name)}</b>${live ? '<span class="live" title="Stop tracking to edit">● Live</span>' : ''}${(s.tags || []).map(t => `<button class="chip" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</span><small>${tabs.length} tabs · ${s.windows.length} win · ${ago(s.created)}</small>
      <select data-mode><option value="original">Original windows</option><option value="single">New window</option><option value="current">Current window</option><option value="replace">Replace current tabs</option></select>
      <button class="pri" data-act="restore">Restore</button><button data-act="rename">Rename</button>${auto ? '' : `<button data-act="tags">Edit tags</button><button data-act="${live ? 'untrack' : 'track'}">${live ? 'Stop tracking' : 'Track window'}</button>`}<button data-act="copy">Copy</button><button data-act="export">⬇</button><button class="danger" data-act="del">Delete</button></div>` +
        (isOpen ? `<div class="b">${s.windows.map((w, wi) => (heads ? `<div class="win">${esc(w.name || `Window ${wi + 1}`)}<small>${w.tabs.length} tabs</small>${!edit ? '' : `<button data-act="winrename" data-wi="${wi}">Rename</button><button class="danger" data-act="windel" data-wi="${wi}">Delete window</button>`}</div>` : '') + '<div class="tiles">' + w.tabs.map((t, ti) => {
          const g = t.group != null ? s.groups?.[t.group] || {} : null;
          return `<div class="tile"${g ? ` style="border-left:3px solid ${COLORS[g.color] || '#999'}"` : ''}><input type="checkbox" data-sel="${wi}:${ti}" aria-label="Select tab"><a href="${esc(t.url)}" data-open="${esc(t.url)}" title="${esc(g?.title ? `[${g.title}] ` : '')}${esc(t.url)}"><span class="th"><img src="${fav(t.url)}"><small>${esc(hostOf(t.url))}</small>${t.pinned ? '📌' : ''}</span><span class="tt">${esc(t.title || t.url)}</span></a>${!edit ? '' : `<button class="x" data-act="rmtab" data-wi="${wi}" data-ti="${ti}" data-url="${esc(t.url)}" aria-label="Remove from session" title="Remove from session">✕</button>`}</div>`;
        }).join('') + '</div>').join('')}<div class="bar" style="margin-top:4px"><button data-act="restoreSel">Restore checked</button></div></div>` : '') + '</div>';
    }).join('') || `<div class="empty">${P.stag && !auto ? 'No sessions with this tag.' : 'Nothing here yet. Save a session, or drag tabs from the right.'}</div>`);
  if (!auto) { $('#ssort').onchange = e => setP('ssort', e.target.value); $('#stag').onchange = e => setP('stag', e.target.value); }
}

let railWins = [], dragged = null;
async function renderRail() {
  railWins = await liveTabs();
  $('#rail').innerHTML = `<h6>OPEN TABS</h6><small class="hint">Drag a tab or window onto a session to add it</small>` +
    railWins.map((w, i) => `<div class="win" draggable="true" data-dragwin="${i}">Window ${i + 1}<small>${w.tabs.length}</small><span class="sp"></span><button data-addto="w:${i}" aria-label="Add window ${i + 1} to a session">Add to…</button></div>` +
      w.tabs.map(t => `<div class="tab" draggable="true" data-drag="${t.id}"><a href="#" data-tab="${t.id}" data-win="${t.windowId}" draggable="false"><img src="${fav(t.url)}" draggable="false"> ${esc(t.title || t.url)}</a><button class="add" data-addto="t:${t.id}" aria-label="Add ${esc(t.title || t.url)} to a session">Add to…</button></div>`).join('')).join('');
}
const clearDrop = () => document.querySelectorAll('.card.drop').forEach(c => c.classList.remove('drop'));
document.addEventListener('dragstart', e => {
  const el = e.target.closest?.('[data-drag],[data-dragwin]'); if (!el) return;
  dragged = el.dataset.dragwin != null ? railWins[+el.dataset.dragwin].tabs : railWins.flatMap(w => w.tabs).filter(t => t.id === +el.dataset.drag);
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/uri-list', dragged.map(t => t.url).join('\n'));
});
document.addEventListener('dragover', e => {
  const card = dragged && e.target.closest?.('#app .card:not([data-live])'); clearDrop(); if (!card) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; card.classList.add('drop');
});
document.addEventListener('drop', async e => {
  const card = dragged && e.target.closest?.('#app .card:not([data-live])'), tabs = dragged; clearDrop(); if (!card) return;
  e.preventDefault(); added(await C.addTabs(card.dataset.id, tabs), tabs.length);
});
document.addEventListener('dragend', () => { dragged = null; clearDrop(); });

async function renderImport() {
  $('#app').innerHTML = `<p>Paste any text containing URLs (plain, Markdown, CSV, HTML, JSON), a OneTab export (each group becomes a window), or a TabKeeper export.</p><textarea id="txt"></textarea>
  <div class="bar" style="margin-top:8px"><button class="pri" id="o">Open as tabs</button><button id="s">Save as session</button><input type="file" id="f" accept=".json"><small>TabKeeper .json backup</small></div>`;
  // OneTab groups (with titles) if it looks like a OneTab export, else one group of bare URLs
  const groups = () => { const t = $('#txt').value, g = C.parseOneTab(t); return g.length ? g : [C.parseUrls(t).map(url => ({ url, title: '' }))].filter(x => x.length); };
  $('#o').onclick = async () => { const u = groups().flat().map(t => t.url); if (u.length < 30 || await ask(`Open ${u.length} tabs?`, { ok: 'Open' })) u.forEach(url => chrome.tabs.create({ url, active: false })); };
  $('#s').onclick = async () => {
    const g = groups(); if (!g.length) return;
    await C.saveSnapshot({ groups: {}, windows: g.map(tabs => ({ state: 'normal', tabs: tabs.map(t => ({ ...t, pinned: false, group: null })) })) }, { name: 'Import ' + new Date().toLocaleString() });
    toast(`Saved ${g.flat().length} URLs`);
  };
  $('#f').onchange = async e => {
    try {
      const data = JSON.parse(await e.target.files[0].text()), n = await C.importSessions(C.validSessions(data));
      toast(`Imported ${n} sessions (${data.sessions.length - n} skipped)`);
    } catch (err) { toast(err.message); }
    e.target.value = '';
  };
}

// Auth/sync run in the service worker; the page asks it via messages.
const bg = async type => { const r = await chrome.runtime.sendMessage({ type }); if (!r?.ok) throw new Error(r?.error || 'No response'); return r.r; };
async function renderAccount() {
  const el = $('#acct'), me = $('#me');
  const st = await bg('status').catch(e => ({ error: e.message })), s = st.state || {};
  // header button: avatar initial when signed in, "Sign in" otherwise
  me.textContent = st.email ? st.email[0].toUpperCase() : 'Sign in'; me.className = st.email ? 'avatar' : '';
  me.title = st.email || 'Account & sync'; me.setAttribute('aria-label', st.email ? 'Account: ' + st.email : 'Sign in');
  const head = '<h3 style="margin-top:0;padding-top:0;border:0">Account &amp; sync</h3>';
  if (st.error) return el.innerHTML = head + `<small>${esc(st.error)}</small>`;
  if (!st.configured) return el.innerHTML = head + "<small>Cloud sync isn't configured in this build.</small>";
  if (!st.email) el.innerHTML = head + `${s.lastError ? `<p><small>${esc(s.lastError)}</small></p>` : ''}<div class="bar"><button class="pri" data-acct="signIn">Sign in with Google</button></div>
    <p><small>Optional. When signed in, your sessions and history snapshots are stored in TabKeeper's cloud (Firebase) under your Google account.</small></p>`;
  else el.innerHTML = head + `<div><b>${esc(st.email)}</b> <small>${s.lastError ? 'Sync error: ' + esc(s.lastError) : s.lastSync ? 'Synced ' + esc(ago(s.lastSync)) : 'Not synced yet'}${s.skipped ? ` · ${+s.skipped} skipped (too large or invalid)` : ''}</small></div>
    <label><input type="checkbox" id="sh" ${(await C.settings()).syncHistory ? 'checked' : ''}> Sync history snapshots</label>
    <div class="bar"><button class="pri" data-acct="syncNow">Sync now</button><button data-acct="signOut">Sign out</button><button class="danger" data-acct="deleteCloud">Delete my cloud data</button></div>`;
  el.querySelectorAll('[data-acct]').forEach(b => b.onclick = async () => {
    const t = b.dataset.acct;
    if (t === 'deleteCloud' && !(await ask('Delete all your TabKeeper data from the cloud and sign out? Sessions on this computer stay.', { ok: 'Delete cloud data', danger: true }))) return;
    b.disabled = true;
    try {
      const r = await bg(t);
      // signed into a different account than last time: copying local sessions into it is the user's call
      if (r?.switched) toast(await ask(`You signed in as a different account. Copy your local sessions into ${r.email}?`, { ok: 'Copy' }) ? (await bg('syncNow'), 'Copied to ' + r.email) : (await bg('signOut'), 'Signed out'));
      else toast({ signIn: 'Signed in', syncNow: 'Sync finished', signOut: 'Signed out', deleteCloud: 'Cloud data deleted' }[t]);
    } catch (e) { toast(e.message); }
    renderAccount();
  });
  if ($('#sh')) $('#sh').onchange = e => C.patchSettings({ syncHistory: e.target.checked });
}
async function renderSettings() {
  const c = await C.settings(), t = await C.trash();
  $('#app').innerHTML = `<h3 style="padding-top:0;border:0">Snapshots &amp; behavior</h3><label>Auto-snapshot every <input type="number" id="am" min="0" value="${c.autoMinutes}" style="width:70px"> min (0 = off)</label>
  <label>Keep last <input type="number" id="ka" min="1" value="${c.keepAuto}" style="width:70px"> auto snapshots</label>
  <label>Confirm before closing more than <input type="number" id="co" min="1" value="${c.confirmOver}" style="width:70px"> tabs</label>
  <label><input type="checkbox" id="lz" ${c.lazy ? 'checked' : ''}> Lazy restore (restored tabs stay unloaded until clicked)</label>
  <label><input type="checkbox" id="dd" ${c.dedupeOnSave ? 'checked' : ''}> Close duplicate tabs on each auto-snapshot</label>
  <div class="bar"><button class="pri" id="sv">Save settings</button><button id="bk">Export backup</button><a href="chrome://extensions/shortcuts" data-open="chrome://extensions/shortcuts">Keyboard shortcuts</a></div>
  <h3>Recently deleted</h3>${t.map(s => `<div class="tab"><a href="#">${esc(s.name)} <small>${C.flat(s).length} tabs</small></a><button data-undel="${esc(s.id)}">Restore</button></div>`).join('') || '<small>Empty</small>'}`;
  $('#sv').onclick = async () => { await C.patchSettings({ autoMinutes: +$('#am').value, keepAuto: +$('#ka').value, lazy: $('#lz').checked, dedupeOnSave: $('#dd').checked, confirmOver: +$('#co').value || 15 }); toast('Saved'); };
  $('#bk').onclick = async () => dl(`tabkeeper-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ v: 1, sessions: await C.sessions() }));
}

async function render() {
  renderSide();
  $('#rail').hidden = view !== 'sessions' || !!query.trim();
  if (query.trim() && view !== 'tabs') return renderSearch();
  ({ tabs: renderTabs, sessions: () => renderSessions(false), history: () => renderSessions(true), import: renderImport, settings: renderSettings })[view]();
}

document.addEventListener('click', async e => {
  const el = e.target, go = n => el.closest(n);
  if (go('[data-v]')) { view = go('[data-v]').dataset.v; location.hash = view; if (view !== 'tabs') { query = ''; $('#q').value = ''; } return render(); }
  if (go('[data-open]')) {
    e.preventDefault();
    const a = go('[data-open]');
    if (a.dataset.tab) { await chrome.tabs.update(+a.dataset.tab, { active: true }); const t = await chrome.tabs.get(+a.dataset.tab); return chrome.windows.update(t.windowId, { focused: true }); }
    return chrome.tabs.create({ url: a.dataset.open });
  }
  if (go('[data-tag]')) return setP('stag', go('[data-tag]').dataset.tag);
  if (go('[data-addto]')) { // keyboard alternative to dragging from the rail
    const [k, v] = go('[data-addto]').dataset.addto.split(':');
    const tabs = k === 'w' ? railWins[+v].tabs : railWins.flatMap(w => w.tabs).filter(t => t.id === +v), saved = (await C.sessions()).filter(s => !s.auto && s.track == null);
    if (!saved.length) return toast('No saved sessions yet');
    const sid = await ask(`Add ${tabs.length} tab${tabs.length === 1 ? '' : 's'} to which session?`, { options: saved.map(s => ({ value: s.id, label: s.name })), ok: 'Add' });
    return sid && added(await C.addTabs(sid, tabs), tabs.length);
  }
  if (go('[data-tab]')) { e.preventDefault(); const a = go('[data-tab]'); await chrome.tabs.update(+a.dataset.tab, { active: true }); return chrome.windows.update(+a.dataset.win, { focused: true }); }
  if (go('[data-close]')) return doClose([+go('[data-close]').dataset.close]);
  if (go('[data-grpclose]')) return doClose(window.__secs[+go('[data-grpclose]').dataset.grpclose].tabs.map(t => t.id));
  if (go('[data-undel]')) { await C.undelete(go('[data-undel]').dataset.undel); return render(); }
  if (go('[data-toggle]')) { const id = go('.card').dataset.id; open.has(id) ? open.delete(id) : open.add(id); return render(); }
  const act = go('[data-act]')?.dataset.act;
  if (!act) return;
  const card = go('.card'), id = card.dataset.id, s = (await C.sessions()).find(x => x.id === id);
  if (!s) return;
  const mode = card.querySelector('[data-mode]')?.value;
  const doRestore = async sel => {
    if (mode !== 'replace') return C.restore(s, { mode, sel });
    const n = (await liveTabs()).flatMap(w => w.tabs).filter(t => !t.pinned).length;
    if (!(await ask(`Close your ${n} open tabs and open this session? They'll be saved as "Before swap".`, { ok: 'Replace', danger: true }))) return;
    await C.restore(s, { mode, sel });
    toast('Replaced current tabs.', { label: 'Undo', fn: async () => toast(`Restored ${await C.undoClose()} tabs`) });
  };
  if (act === 'restore') {
    const n = C.flat(s).length;
    if (mode === 'replace' || n < 40 || await ask(`Open ${n} tabs?`, { ok: 'Open' })) await doRestore();
  }
  if (act === 'restoreSel') { const sel = new Set([...card.querySelectorAll('[data-sel]:checked')].map(c => c.dataset.sel)); if (sel.size) await doRestore(sel); }
  if (act === 'rename') { const n = await ask('Name', { input: s.name, ok: 'Rename' }); if (n) { await C.patchSession(id, { name: n }); render(); } }
  const wi = +go('[data-act]').dataset.wi;
  // removeTab/deleteWindow return the previous session, or 'empty' when the session went to trash
  const undoEdit = (r, msg) => r && toast(r === 'empty' ? 'Session was empty — moved to Recently deleted.' : msg, { label: 'Undo', fn: () => r === 'empty' ? C.undelete(id) : C.patchSession(id, { windows: r.windows }) });
  if (act === 'star') await C.patchSession(id, { starred: !s.starred });
  if (act === 'tags') { const v = await ask('Tags (comma-separated)', { input: (s.tags || []).join(', '), ok: 'Save' }); if (v != null) await C.patchSession(id, { tags: C.cleanTags(v.split(',')) }); }
  if (act === 'rmtab') { const b = go('[data-act]').dataset, r = await C.removeTab(id, wi, +b.ti, b.url); r ? undoEdit(r, 'Removed from session.') : toast('Session changed, try again'); }
  if (act === 'winrename') { const v = await ask('Window name', { input: s.windows[wi].name || '', ok: 'Rename' }); if (v != null) await C.renameWindow(id, wi, v.trim().slice(0, 100)); }
  if (act === 'windel' && await ask(`Delete "${s.windows[wi].name || `Window ${wi + 1}`}" (${s.windows[wi].tabs.length} tabs) from this session?`, { ok: 'Delete', danger: true })) undoEdit(await C.deleteWindow(id, wi), 'Window deleted.');
  if (act === 'track') {
    const wins = await liveTabs();
    const v = await ask(`Track a window? Its tabs replace this session's tabs and stay in sync until it closes.`, { options: wins.map((w, i) => ({ value: w.id, label: `Window ${i + 1} — ${w.tabs[0].title || w.tabs[0].url} (${w.tabs.length} tabs)` })), ok: 'Track' });
    if (v) await C.trackWindow(id, +v);
  }
  if (act === 'untrack') await C.patchSession(id, { track: null });
  if (act === 'copy') copy(C.format(C.flat(s), 'md'));
  if (act === 'export') dl(`${s.name.replace(/[^\w-]+/g, '_')}.json`, JSON.stringify({ v: 1, sessions: [s] }));
  if (act === 'del') { await C.deleteSession(id); render(); }
});
document.addEventListener('click', e => {
  const cb = e.target.closest('[data-pick]'); if (!cb) return;
  const shown = window.__shown, i = shown.findIndex(t => t.id === +cb.dataset.pick);
  if (e.shiftKey && lastIdx != null) { const [a, b] = [lastIdx, i].sort((x, y) => x - y); shown.slice(a, b + 1).forEach(t => cb.checked ? picked.add(t.id) : picked.delete(t.id)); }
  else cb.checked ? picked.add(shown[i].id) : picked.delete(shown[i].id);
  lastIdx = i; renderTabs();
});
document.addEventListener('change', e => {
  const g = e.target.dataset.grp; if (g == null) return;
  window.__secs[+g].tabs.forEach(t => e.target.checked ? picked.add(t.id) : picked.delete(t.id)); renderTabs();
});
document.addEventListener('keydown', async e => {
  if (view !== 'tabs' || !picked.size || $('#ask')?.open || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { doClose([...picked]); }
  if (e.key === 'Escape') { picked.clear(); renderTabs(); }
});
$('#q').addEventListener('input', e => { query = e.target.value; render(); });
chrome.storage.onChanged.addListener((c, area) => { if (area !== 'local') return; renderSide(); if (c.auth || c.syncState) renderAccount(); if (['sessions', 'history'].includes(view) && !query) render(); });
let tm; const live = () => { clearTimeout(tm); tm = setTimeout(() => { if (view === 'tabs') renderTabs(); if (view === 'sessions' && !$('#rail').hidden) renderRail(); renderSide(); }, 250); };
['onCreated', 'onRemoved', 'onUpdated', 'onMoved', 'onAttached', 'onDetached'].forEach(ev => chrome.tabs[ev].addListener(live));
chrome.windows.onRemoved.addListener(live);
addEventListener('hashchange', () => { view = location.hash.slice(1) || 'tabs'; render(); });
render();
renderAccount();
