// Cloud sync of sessions + history snapshots via Firestore REST. Runs in the service worker only.
// Doc: users/{uid}/sessions/{id} = { data: JSON string, updated: int ms, deleted: bool, auto: bool }.
// syncState (chrome.storage.local): { uid, lastSync, lastError, skipped, synced: {id: version known on the server} }.
import { FIREBASE } from './config.js';
import { configured, user, token, signOut } from './auth.js';
import { sessions, settings, tombstones, applySync } from './core.js';
import { planSync, planPush, parseRemote, isCloudReset } from './parse.js';

const base = uid => `https://firestore.googleapis.com/v1/projects/${FIREBASE.projectId}/databases/(default)/documents/users/${uid}/sessions`;
const doc = (uid, id) => `${base(uid)}/${encodeURIComponent(id)}`;
async function api(method, url, body) {
  const t = await token();
  if (!t) throw new Error('Signed out');
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + t, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`Cloud ${method} failed (${r.status})`);
  return r.json().catch(() => null);
}
const meta = f => ({ updated: +(f?.updated?.integerValue ?? 0), deleted: !!f?.deleted?.booleanValue, auto: !!f?.auto?.booleanValue });
// Metadata only (field mask): the full `data` is fetched just for docs we pull.
async function list(uid) {
  const out = [];
  let page = '';
  do {
    const r = await api('GET', `${base(uid)}?pageSize=300&mask.fieldPaths=updated&mask.fieldPaths=deleted&mask.fieldPaths=auto${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    for (const d of r?.documents || []) out.push({ id: d.name.split('/').pop(), ...meta(d.fields) });
    page = r?.nextPageToken;
  } while (page);
  return out;
}
const fetchDoc = async (uid, id) => { const d = await api('GET', doc(uid, id)); return { id, ...meta(d?.fields), data: d?.fields?.data?.stringValue ?? '' }; };
// w: {id, data, updated, auto} or a tombstone {id, t, auto}. exists: only update an existing doc (never create).
const write = (uid, w, deleted, exists) => api('PATCH', doc(uid, w.id) + (exists ? '?currentDocument.exists=true' : ''),
  { fields: { data: { stringValue: deleted ? '' : w.data }, updated: { integerValue: String(deleted ? w.t : w.updated) }, deleted: { booleanValue: deleted }, auto: { booleanValue: !!w.auto } } });
const getState = async () => (await chrome.storage.local.get('syncState')).syncState || {};
const setState = async s => chrome.storage.local.set({ syncState: { ...(await getState()), ...s } });

let running = null, deleting = false;
// full (default): list remote metadata and reconcile. Otherwise push only local changes since the last sync, falling
// back to full when something was never synced or a write fails. A full request during a light run runs after it.
export const syncNow = ({ full = true } = {}) => running ? (full ? running.then(() => syncNow()) : running) : (running = run(full).finally(() => { running = null; }));
async function run(full) {
  if (!configured() || deleting) return;
  const a = await user();
  if (!a) return;
  try {
    const [local, tombs, cfg, st] = await Promise.all([sessions(), tombstones(), settings(), getState()]);
    const synced = (st.uid === a.uid && st.synced) || {}, opts = { syncHistory: cfg.syncHistory };
    if (!full) {
      const p = planPush(local, tombs, synced, opts);
      if (!p.needFull) {
        try {
          for (const w of p.push) { await write(a.uid, w, false, true); synced[w.id] = w.updated; }
          for (const t of p.pushDeleted) { await write(a.uid, t, true, true); synced[t.id] = t.t; }
          if (p.push.length || p.pushDeleted.length) await setState({ synced });
          return;
        } catch {} // e.g. doc gone after a cloud reset: the full sync below decides
      }
    }
    const remote = await list(a.uid);
    if (isCloudReset(synced, remote)) { // don't re-upload what another device deleted
      await chrome.storage.local.remove('auth');
      return await chrome.storage.local.set({ syncState: { uid: a.uid, lastError: 'Cloud data was deleted from another device. Signed out; local sessions kept.' } });
    }
    const p = planSync(local, remote, tombs, opts), planned = new Map(local.map(s => [s.id, s.updated ?? s.created]));
    let skipped = p.skipped;
    const pulled = [];
    for (const { id } of p.pull) { const s = parseRemote(await fetchDoc(a.uid, id), opts); s ? pulled.push(s) : skipped++; }
    if (pulled.length || p.deleteLocal.length) await applySync(pulled, p.deleteLocal, planned);
    const next = Object.fromEntries(remote.map(d => [d.id, d.updated]));
    for (const w of p.push) { await write(a.uid, w, false); next[w.id] = w.updated; }
    for (const t of p.pushDeleted) { await write(a.uid, t, true); next[t.id] = t.t; }
    await setState({ uid: a.uid, lastSync: Date.now(), lastError: null, skipped, synced: next });
  } catch (e) {
    await setState({ lastError: String(e?.message || e) }); // keep local data; retry on next trigger
  }
}

// Delete every doc under users/{uid}/sessions, then sign out (the uid is kept to detect account switches).
export async function deleteCloud() {
  const a = await user();
  if (!a) return;
  deleting = true;
  try {
    await running?.catch(() => {});
    for (const d of await list(a.uid)) await api('DELETE', doc(a.uid, d.id));
    await signOut();
  } finally { deleting = false; }
}
