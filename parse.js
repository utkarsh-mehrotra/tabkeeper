// Pure helpers (no chrome.*), so they run under node --test.
const SAFE = /^(https?|file|ftp):/i;

// query: words AND, "phrases", -neg, url:foo, title:foo, tag:foo (exact tag, from t.tags)
export function matcher(query) {
  const toks = [...query.matchAll(/(-?)(?:(url|title|tag):)?(?:"([^"]+)"|(\S+))/g)].map(m => ({ neg: !!m[1], field: m[2], v: (m[3] || m[4]).toLowerCase() }));
  return t => toks.every(k => {
    if (k.field === 'tag') return (t.tags || []).some(x => x.toLowerCase() === k.v) !== k.neg;
    const hay = (k.field === 'url' ? t.url : k.field === 'title' ? t.title : `${t.title} ${t.url}`).toLowerCase();
    return hay.includes(k.v) !== k.neg;
  });
}

export function format(tabs, fmt) {
  const csv = v => `"${String(v).replace(/"/g, '""')}"`;
  switch (fmt) {
    case 'md': return tabs.map(t => `- [${(t.title || t.url).replace(/[\[\]]/g, '')}](${t.url})`).join('\n');
    case 'csv': return 'title,url\n' + tabs.map(t => `${csv(t.title)},${csv(t.url)}`).join('\n');
    case 'json': return JSON.stringify(tabs.map(({ title, url }) => ({ title, url })), null, 2);
    default: return tabs.map(t => t.url).join('\n');
  }
}

export const parseUrls = text => [...new Set(text.match(/https?:\/\/[^\s<>"')\]]+/g) || [])];

// OneTab export: "url | title" per line, blank line between groups. [] if it doesn't look like one.
export function parseOneTab(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  if (!/^https?:\/\/\S+ \| /m.test(text) || lines.filter(l => /^https?:\/\/\S+( \| |$)/.test(l)).length * 2 < lines.length) return [];
  return text.split(/\n\s*\n/).map(b => b.split('\n').map(l => l.trim().match(/^((?:https?|file|ftp):\S+)(?: \| (.*))?$/i))
    .filter(Boolean).map(m => ({ url: m[1], title: m[2] || '' }))).filter(g => g.length);
}

// Sanitize a parsed backup file ({sessions:[...]}) before it touches storage.
// Strings only, trimmed, non-empty, deduped, max 20.
export const cleanTags = a => Array.isArray(a) ? [...new Set(a.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean))].slice(0, 20) : [];
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
export function validSessions(data) {
  if (!isObj(data) || !Array.isArray(data.sessions)) throw new Error('Not a TabKeeper backup');
  return data.sessions.flatMap(s => {
    if (!isObj(s) || !Array.isArray(s.windows)) return [];
    const windows = s.windows.flatMap(w => {
      const tabs = (Array.isArray(w?.tabs) ? w.tabs : []).filter(t => typeof t?.url === 'string' && SAFE.test(t.url))
        .map(t => ({ url: t.url, title: String(t.title ?? ''), pinned: !!t.pinned, group: Number.isInteger(t.group) ? t.group : null }));
      if (!tabs.length) return [];
      const geo = Object.fromEntries(['left', 'top', 'width', 'height'].filter(k => Number.isFinite(w[k])).map(k => [k, w[k]]));
      return [{ state: String(w.state ?? 'normal'), ...geo, ...(typeof w.name === 'string' && w.name && { name: w.name.slice(0, 100) }), tabs }];
    });
    if (!windows.length) return [];
    return [{
      id: s.id != null && s.id !== '' ? String(s.id) : crypto.randomUUID(),
      name: String(s.name ?? ''), created: Number.isFinite(s.created) ? s.created : Date.now(), ...(Number.isFinite(s.updated) && { updated: s.updated }),
      auto: !!s.auto, starred: !!s.starred, tags: cleanTags(s.tags), groups: isObj(s.groups) ? s.groups : {}, windows,
    }];
  });
}

// ---- Cloud sync planning (pure). Remote docs: users/{uid}/sessions/{id} = {data, updated, deleted, auto}.
// Newer `updated` wins (missing = created); equal = no-op. Remote data is untrusted: parseRemote validates it.
export const MAX_DOC = 900 * 1024;
const ver = s => s.updated ?? s.created ?? 0;
const okId = id => /^[\w-]{1,128}$/.test(id); // safe as a Firestore doc id
// Upload form of a local session (no `track`: window ids are per-device), or null if too large.
const encode = l => { const { track, ...rest } = l, data = JSON.stringify(rest); return new TextEncoder().encode(data).length > MAX_DOC ? null : data; };

// Full reconcile on metadata. remote: [{id, updated, deleted, auto}] (listed without `data`); tombs: [{id, t, auto, prune}].
// Returns ids to pull (caller fetches each doc and runs parseRemote). Prune tombstones (keepAuto housekeeping) are
// device-local: they never delete remotely and the id is not re-pulled.
export function planSync(local, remote, tombs = [], { syncHistory = true } = {}) {
  const L = new Map(local.map(s => [s.id, s])), R = new Map(remote.map(d => [d.id, d])), T = new Map(tombs.map(t => [t.id, t]));
  const out = { push: [], pushDeleted: [], pull: [], deleteLocal: [], skipped: 0 };
  for (const id of new Set([...L.keys(), ...R.keys(), ...T.keys()])) {
    const l = L.get(id), r = R.get(id), t = T.get(id);
    if (!okId(id)) { if (l) out.skipped++; continue; }
    if (l) {
      if (l.auto && !syncHistory) continue;
      if (r && ver(l) === r.updated) continue;
      if (!r || ver(l) > r.updated) { const data = encode(l); data ? out.push.push({ id, data, updated: ver(l), auto: !!l.auto }) : out.skipped++; }
      else if (r.deleted) out.deleteLocal.push(id);
      else out.pull.push({ id, updated: r.updated });
      continue;
    }
    if ((r?.auto || t?.auto) && !syncHistory) continue;
    if (t?.prune) continue;
    if (t && r && !r.deleted && t.t > r.updated) out.pushDeleted.push({ id, t: t.t, auto: !!t.auto });
    else if (r && !r.deleted && (!t || r.updated > t.t)) out.pull.push({ id, updated: r.updated });
  }
  return out;
}

// A fetched doc {id, data, updated} -> validated session (updated from the doc), or null if invalid/excluded.
export function parseRemote(doc, { syncHistory = true } = {}) {
  let s;
  try { s = validSessions({ sessions: [JSON.parse(doc.data)] })[0]; } catch {}
  if (!s || s.id !== doc.id || (s.auto && !syncHistory)) return null;
  return { ...s, updated: doc.updated };
}

// Push-only plan (no remote list) from `synced` = {id: version last known on the server}. needFull when a session was
// never synced (creating docs is left to a full sync, which can detect a cloud reset first).
export function planPush(local, tombs, synced, { syncHistory = true } = {}) {
  const out = { push: [], pushDeleted: [], skipped: 0, needFull: false }, has = id => Object.hasOwn(synced, id), ids = new Set(local.map(l => l.id));
  for (const l of local) {
    if ((l.auto && !syncHistory) || !okId(l.id)) continue;
    if (!has(l.id)) { out.needFull = true; continue; }
    if (ver(l) > synced[l.id]) { const data = encode(l); data ? out.push.push({ id: l.id, data, updated: ver(l), auto: !!l.auto }) : out.skipped++; }
  }
  for (const t of tombs) if (!t.prune && !(t.auto && !syncHistory) && !ids.has(t.id) && has(t.id) && t.t > synced[t.id]) out.pushDeleted.push({ id: t.id, t: t.t, auto: !!t.auto });
  return out;
}

// Remote docs are only ever removed by "Delete my cloud data", so if none of the docs this device synced remain,
// the cloud was reset from another device.
export const isCloudReset = (synced, remote) => Object.keys(synced).length > 0 && !remote.some(d => Object.hasOwn(synced, d.id));
