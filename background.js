import { saveSession, saveSnapshot, settings, closeDuplicates, capture, syncTracked, untrack } from './core.js';

const badge = async () => {
  const n = (await chrome.tabs.query({})).length;
  chrome.action.setBadgeText({ text: String(n) });
  chrome.action.setBadgeBackgroundColor({ color: n > 40 ? '#d93025' : n > 20 ? '#e8710a' : '#5f6368' });
};
const arm = async () => {
  const { autoMinutes } = await settings();
  await chrome.alarms.clear('auto');
  if (autoMinutes > 0) chrome.alarms.create('auto', { periodInMinutes: autoMinutes });
};
const openDash = async hash => {
  const url = chrome.runtime.getURL('dashboard.html');
  const [t] = await chrome.tabs.query({ url });
  if (t) { await chrome.tabs.update(t.id, { active: true, url: url + (hash || '') }); await chrome.windows.update(t.windowId, { focused: true }); }
  else await chrome.tabs.create({ url: url + (hash || '') });
};
const stash = async () => {
  const s = await saveSession({ name: 'Stash ' + new Date().toLocaleString() });
  if (!s) return;
  const tabs = await chrome.tabs.query({ windowType: 'normal', pinned: false });
  await openDash('#sessions');
  await chrome.tabs.remove(tabs.filter(t => !t.url.startsWith(chrome.runtime.getURL(''))).map(t => t.id));
};

// Per-window snapshot cache in storage.session (survives SW restarts), so a window can be saved after it closes.
const dirty = new Set();
let cacheTimer, cq = Promise.resolve();
const cacheOp = fn => (cq = cq.then(fn, fn));
const getCache = async () => (await chrome.storage.session.get('winCache')).winCache || {};
const mark = id => { if (!(id >= 0)) return; dirty.add(id); clearTimeout(cacheTimer); cacheTimer = setTimeout(flush, 1000); };
const flush = () => cacheOp(async () => {
  const ids = [...dirty]; dirty.clear();
  const c = await getCache();
  for (const id of ids) {
    const snap = await capture(null, id);
    if (snap.windows.length) { c[id] = snap; await syncTracked(id, snap); }
    // window already gone: keep the entry for windows.onRemoved
    else if (await chrome.windows.get(id).catch(() => null)) delete c[id];
  }
  await chrome.storage.session.set({ winCache: c });
});
const seed = () => chrome.windows.getAll().then(ws => ws.forEach(w => mark(w.id)));
chrome.windows.onRemoved.addListener(id => cacheOp(async () => {
  dirty.delete(id);
  const tracked = await untrack(id); // tracked session already holds this window's content
  const c = await getCache(), snap = c[id];
  if (!snap) return;
  delete c[id];
  await chrome.storage.session.set({ winCache: c });
  if (!tracked && snap.windows[0].tabs.length >= 2) await saveSnapshot(snap, { name: 'Closed window ' + new Date().toLocaleString(), auto: true });
}));
chrome.tabs.onCreated.addListener(t => mark(t.windowId));
chrome.tabs.onRemoved.addListener((id, i) => i.isWindowClosing || mark(i.windowId));
chrome.tabs.onUpdated.addListener((id, i, t) => (i.status === 'complete' || i.url || i.title || 'pinned' in i || 'groupId' in i) && mark(t.windowId));
chrome.tabs.onMoved.addListener((id, i) => mark(i.windowId));
chrome.tabs.onAttached.addListener((id, i) => mark(i.newWindowId));
chrome.tabs.onDetached.addListener((id, i) => mark(i.oldWindowId));
chrome.tabGroups.onUpdated.addListener(g => mark(g.windowId));

chrome.runtime.onInstalled.addListener(() => { arm(); badge(); seed(); });
chrome.runtime.onStartup.addListener(() => { arm(); badge(); seed(); untrack(); }); // window ids change across restarts
chrome.storage.onChanged.addListener(c => { if (c.settings) arm(); });
chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== 'auto') return;
  if ((await settings()).dedupeOnSave) await closeDuplicates(true, true);
  await saveSession({ name: 'Auto ' + new Date().toLocaleString(), auto: true });
});
['onCreated', 'onRemoved'].forEach(e => chrome.tabs[e].addListener(badge));
chrome.commands.onCommand.addListener(c => {
  if (c === 'save-session') saveSession();
  if (c === 'stash-session') stash();
  if (c === 'open-dashboard') openDash();
});

chrome.action.onClicked.addListener(() => openDash());
