export { matcher, format, parseUrls, parseOneTab, validSessions, cleanTags } from './parse.js';
export const DEFAULTS = { autoMinutes: 5, keepAuto: 48, lazy: true, dedupeOnSave: false, confirmOver: 15, syncHistory: true };
const OWN = chrome.runtime.getURL('');
// One lock across the service worker and every dashboard page (Web Locks), so read-modify-writes don't interleave.
const lock = fn => navigator.locks.request('tabkeeper', fn);

export const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings });
export const patchSettings = patch => lock(async () => chrome.storage.local.set({ settings: { ...(await settings()), ...patch } }));
export const sessions = async () => (await chrome.storage.local.get('sessions')).sessions || [];
export const trash = async () => (await chrome.storage.local.get('trash')).trash || [];
const put = s => chrome.storage.local.set({ sessions: s });
// Deletions recorded for sync: [{id, t, auto, prune?}], newest first, max 500, 30 days. prune = keepAuto housekeeping (device-local).
export const tombstones = async () => (await chrome.storage.local.get('tombstones')).tombstones || [];
const tomb = async (gone, keep = true, prune = false) => {
  const now = Date.now(), ids = new Set(gone.map(s => s.id));
  const t = [...(keep ? gone.map(s => ({ id: s.id, t: now, auto: !!s.auto, ...(prune && { prune }) })) : []), ...(await tombstones()).filter(x => !ids.has(x.id))];
  await chrome.storage.local.set({ tombstones: t.filter(x => now - x.t < 30 * 864e5).slice(0, 500) });
};
// keepAuto pruning. Prune tombstones only stop this device re-pulling them; other devices' copies are untouched.
const prune = async (all, cfg) => {
  const drop = new Set(all.filter(x => x.auto).slice(cfg.keepAuto).map(x => x.id));
  if (drop.size) await tomb(all.filter(x => drop.has(x.id)), true, true);
  return all.filter(x => !drop.has(x.id));
};

export const savable = u => !!u && !u.startsWith(OWN) && !/^(chrome:\/\/newtab|chrome:\/\/new-tab-page|about:blank)/.test(u);
const norm = u => u.replace(/#.*$/, '');
const sig = s => s.windows.flatMap(w => w.tabs.map(t => t.url)).join('\n');

export async function capture(tabIds, windowId) {
  const [wins, groups] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    chrome.tabGroups.query({}),
  ]);
  const gmap = Object.fromEntries(groups.map(g => [g.id, { title: g.title, color: g.color }]));
  const ids = tabIds && new Set(tabIds);
  const windows = wins.filter(w => !w.incognito && (windowId == null || w.id === windowId)).map(w => ({
    state: w.state, left: w.left, top: w.top, width: w.width, height: w.height,
    tabs: w.tabs.filter(t => (!ids || ids.has(t.id)) && savable(t.url || t.pendingUrl)).map(t => ({
      url: t.url || t.pendingUrl, title: t.title || '', pinned: t.pinned,
      group: t.groupId >= 0 ? t.groupId : null,
    })),
  })).filter(w => w.tabs.length);
  const used = new Set(windows.flatMap(w => w.tabs.map(t => t.group)).filter(g => g != null));
  return { windows, groups: Object.fromEntries(Object.entries(gmap).filter(([k]) => used.has(+k))) };
}

export const saveSession = ({ name, auto = false, tabIds } = {}) => lock(async () => insert(await capture(tabIds), name, auto));
export const saveSnapshot = (snap, { name, auto = false } = {}) => lock(() => insert(snap, name, auto));

async function insert(snap, name, auto) {
  const cfg = await settings();
  if (!snap.windows.length) return null;
  let all = await sessions();
  const now = Date.now(), s = { id: crypto.randomUUID(), name: name || new Date().toLocaleString(), created: now, updated: now, auto, ...snap };
  if (auto) {
    // compare with this device's last auto snapshot: synced ones from other devices interleave by time
    const { lastAuto } = await chrome.storage.local.get('lastAuto');
    const last = lastAuto ? all.find(x => x.id === lastAuto) : all.find(x => x.auto);
    if (last && sig(last) === sig(s)) return null;
    await chrome.storage.local.set({ lastAuto: s.id });
  }
  all.unshift(s);
  await put(await prune(all, cfg));
  return s;
}

// Apply a sync plan: upsert pulled sessions, move remotely-deleted ones to trash (no new tombstone).
// planned: Map id -> local version when the plan was made (absent = didn't exist); ids changed since are skipped and
// get pushed next sync. A local `track` is kept. No pruning here: the next local insert prunes.
export const applySync = (pull, del, planned) => lock(async () => {
  const all = await sessions(), byId = new Map(all.map(s => [s.id, s]));
  const same = id => { const c = byId.get(id); return (c ? c.updated ?? c.created : undefined) === planned.get(id); };
  const up = pull.filter(s => same(s.id)).map(s => ({ ...s, ...(byId.get(s.id)?.track != null && { track: byId.get(s.id).track }) }));
  const dl = new Set(del.filter(same)), ids = new Set([...up.map(s => s.id), ...dl]), gone = all.filter(s => dl.has(s.id));
  if (up.length) await tomb(up, false); // pulled = alive again
  await put([...up, ...all.filter(s => !ids.has(s.id))].sort((a, b) => b.created - a.created));
  if (gone.length) await chrome.storage.local.set({ trash: [...gone, ...(await trash())].slice(0, 20) });
});

// Merge imported sessions: skip ids already stored or repeated in the list. Returns count added.
export const importSessions = list => lock(async () => {
  const all = await sessions(), have = new Set(all.map(s => s.id));
  const add = list.filter(s => !have.has(s.id) && have.add(s.id));
  await put([...add, ...all].sort((a, b) => b.created - a.created));
  return add.length;
});

export const patchSession = (id, patch) => lock(async () => {
  const all = await sessions();
  const s = all.find(x => x.id === id);
  if (s) Object.assign(s, patch, { updated: Date.now() });
  await put(all);
});

// Skips URLs already in the session. Returns count added.
export const addTabs = (id, tabs) => lock(async () => {
  const all = await sessions();
  const s = all.find(x => x.id === id);
  if (!s) return 0;
  const have = new Set(flat(s).map(t => t.url)), add = tabs.filter(t => !have.has(t.url) && have.add(t.url));
  s.windows.at(-1).tabs.push(...add.map(t => ({ url: t.url, title: t.title || '', pinned: false, group: null })));
  if (add.length) s.updated = Date.now();
  await put(all);
  return add.length;
});

// fn mutates the session; empty windows are dropped. Returns the previous session (for undo),
// or 'empty' if nothing was left, in which case the untouched session goes to trash via deleteSession.
const editSession = async (id, fn) => {
  const r = await lock(async () => {
    const all = await sessions(), s = all.find(x => x.id === id);
    if (!s) return null;
    const prev = structuredClone(s);
    if (fn(s) === false) return null;
    s.windows = s.windows.filter(w => w.tabs.length);
    if (!s.windows.length) return 'empty';
    s.updated = Date.now();
    await put(all);
    return prev;
  });
  if (r === 'empty') await deleteSession(id);
  return r;
};
// url guards against the session having changed since it was rendered (returns null then)
export const removeTab = (id, wi, ti, url) => editSession(id, s => s.windows[wi]?.tabs[ti]?.url === url ? void s.windows[wi].tabs.splice(ti, 1) : false);
export const deleteWindow = (id, wi) => editSession(id, s => s.windows.splice(wi, 1));
export const renameWindow = (id, wi, name) => editSession(id, s => { if (s.windows[wi]) s.windows[wi].name = name; });

// Tracked sessions mirror a live window (track = windowId) until it closes or the browser restarts.
export const syncTracked = (windowId, snap) => lock(async () => {
  if (!snap.windows.length) return;
  const all = await sessions();
  let changed = false;
  for (const s of all.filter(s => !s.auto && s.track === windowId)) {
    const next = { windows: snap.windows.map(w => ({ ...w, ...(s.windows[0]?.name && { name: s.windows[0].name }) })), groups: snap.groups };
    // >1 tab gone in one sync = bulk close (stash/replace/close all): stop tracking so the saved copy stays whole
    if (flat(next).length < flat(s).length - 1) { s.track = null; changed = true; continue; }
    if (JSON.stringify(next) === JSON.stringify({ windows: s.windows, groups: s.groups })) continue; // no-op: avoid re-render churn
    Object.assign(s, next, { updated: Date.now() }); changed = true;
  }
  if (changed) await put(all);
});
// Overwrites the session with the window's tabs; the previous content goes to trash as a separate session.
export const trackWindow = async (id, windowId) => {
  const snap = await capture(undefined, windowId);
  return lock(async () => {
    const all = await sessions(), s = all.find(x => x.id === id);
    if (!s) return;
    await chrome.storage.local.set({ trash: [{ ...structuredClone(s), id: crypto.randomUUID(), name: `${s.name} (before tracking)` }, ...(await trash())].slice(0, 20) });
    Object.assign(s, { track: windowId, updated: Date.now() }, snap.windows.length && { windows: snap.windows, groups: snap.groups });
    await put(all);
  });
};
// windowId omitted = untrack all. Returns true if any session was tracking it.
export const untrack = windowId => lock(async () => {
  const all = await sessions(), hit = all.filter(s => s.track != null && (windowId == null || s.track === windowId));
  hit.forEach(s => { s.track = null; });
  if (hit.length) await put(all);
  return hit.length > 0;
});

export const deleteSession = id => lock(async () => {
  const all = await sessions();
  const s = all.find(x => x.id === id);
  await put(all.filter(x => x.id !== id));
  if (s) await chrome.storage.local.set({ trash: [s, ...(await trash())].slice(0, 20) });
  if (s) await tomb([s]);
});

export const undelete = id => lock(async () => {
  const t = await trash();
  const s = t.find(x => x.id === id);
  if (!s) return;
  await chrome.storage.local.set({ trash: t.filter(x => x.id !== id) });
  await tomb([s], false);
  await put([{ ...s, updated: Date.now() }, ...(await sessions())].sort((a, b) => b.created - a.created));
});

// sel: Set of "wi:ti" keys, or undefined for everything. mode: original | single | current | replace
export async function restore(s, { mode = 'original', sel, lazy } = {}) {
  lazy ??= (await settings()).lazy;
  if (mode === 'replace') {
    const before = (await chrome.tabs.query({ windowType: 'normal', pinned: false })).filter(t => !(t.url || t.pendingUrl || '').startsWith(OWN)).map(t => t.id);
    await saveSession({ name: 'Before swap ' + new Date().toLocaleString() });
    await restore(s, { sel, lazy });
    return closeTabs(before);
  }
  const lazyIds = new Set();
  const groupBuckets = {};
  let single = null;
  for (const [wi, w] of s.windows.entries()) {
    const tabs = w.tabs.map((t, ti) => ({ ...t, ti })).filter(t => !sel || sel.has(`${wi}:${t.ti}`));
    if (!tabs.length) continue;
    let win, rest = tabs;
    if (mode === 'current') win = await chrome.windows.getCurrent();
    else if (mode === 'single' && single) win = single;
    else {
      const o = { url: tabs[0].url, focused: wi === 0 };
      if (mode === 'original' && w.state === 'normal') Object.assign(o, { left: w.left, top: w.top, width: w.width, height: w.height });
      win = await chrome.windows.create(o);
      if (mode === 'single') single = win;
      const first = win.tabs[0];
      if (tabs[0].pinned) await chrome.tabs.update(first.id, { pinned: true });
      track(tabs[0], first.id);
      rest = tabs.slice(1);
    }
    for (const t of rest) {
      const c = await chrome.tabs.create({ windowId: win.id, url: t.url, active: false, pinned: t.pinned });
      track(t, c.id);
      if (lazy) lazyIds.add(c.id);
    }
    function track(t, id) { if (t.group != null) (groupBuckets[`${win.id}:${t.group}`] ??= { windowId: win.id, g: t.group, ids: [] }).ids.push(id); }
  }
  for (const b of Object.values(groupBuckets)) {
    try {
      const gid = await chrome.tabs.group({ tabIds: b.ids, createProperties: { windowId: b.windowId } });
      const meta = s.groups?.[b.g];
      if (meta) await chrome.tabGroups.update(gid, { title: meta.title, color: meta.color });
    } catch {}
  }
  if (lazy && lazyIds.size) discardWhenReady(lazyIds);
}

function discardWhenReady(ids) {
  const done = id => { ids.delete(id); chrome.tabs.discard(id).catch(() => {}); };
  const fn = (id, info, tab) => { if (ids.has(id) && (info.title || info.status === 'complete')) done(id); if (!ids.size) chrome.tabs.onUpdated.removeListener(fn); };
  chrome.tabs.onUpdated.addListener(fn);
  setTimeout(() => { [...ids].forEach(done); chrome.tabs.onUpdated.removeListener(fn); }, 15000);
}

export const flat = s => s.windows.flatMap(w => w.tabs);

export async function closeDuplicates(record = true, auto = false) {
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const seen = new Map(), kill = [];
  for (const t of tabs.sort((a, b) => (b.pinned - a.pinned) || (b.active - a.active))) {
    const k = norm(t.url || '');
    if (!savable(k)) continue;
    seen.has(k) ? kill.push(t.id) : seen.set(k, t.id);
  }
  if (record) return closeTabs(kill, { auto });
  if (kill.length) await chrome.tabs.remove(kill);
  return kill.length;
}

// Close tabs but keep a restorable record (last 10 user batches + 5 auto batches; Undo ignores auto ones).
export async function closeTabs(ids, { auto = false } = {}) {
  const tabs = (await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)))).filter(Boolean);
  if (!tabs.length) return 0;
  const batch = { t: Date.now(), auto, tabs: tabs.map(t => ({ url: t.url || t.pendingUrl, title: t.title, pinned: t.pinned, windowId: t.windowId, index: t.index })) };
  const { closed = [] } = await chrome.storage.local.get('closed'), all = [batch, ...closed];
  await chrome.storage.local.set({ closed: [...all.filter(b => !b.auto).slice(0, 10), ...all.filter(b => b.auto).slice(0, 5)] });
  await chrome.tabs.remove(tabs.map(t => t.id));
  return tabs.length;
}
export async function undoClose() {
  const { closed = [] } = await chrome.storage.local.get('closed');
  const i = closed.findIndex(b => !b.auto), b = closed[i];
  if (!b) return 0;
  await chrome.storage.local.set({ closed: closed.filter((_, j) => j !== i) });
  const wins = new Set((await chrome.windows.getAll()).map(w => w.id));
  let n = 0;
  for (const t of [...b.tabs].sort((a, z) => a.index - z.index)) {
    try { await chrome.tabs.create({ url: t.url, active: false, pinned: t.pinned, ...(wins.has(t.windowId) && { windowId: t.windowId }) }); n++; } catch {}
  }
  return n;
}
export const closedCount = async () => ((await chrome.storage.local.get('closed')).closed || []).filter(b => !b.auto).length;
