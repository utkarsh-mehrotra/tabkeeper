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
      name: String(s.name ?? ''), created: Number.isFinite(s.created) ? s.created : Date.now(),
      auto: !!s.auto, starred: !!s.starred, tags: cleanTags(s.tags), groups: isObj(s.groups) ? s.groups : {}, windows,
    }];
  });
}
