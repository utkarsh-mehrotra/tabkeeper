import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matcher, format, parseUrls, validSessions, parseOneTab, cleanTags, planSync, parseRemote, planPush, isCloudReset } from './parse.js';

const gh = { title: 'GitHub Docs', url: 'https://github.com/docs' };
const mdn = { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/' };

test('matcher', () => {
  assert.ok(matcher('github docs')(gh));
  assert.ok(!matcher('github mozilla')(gh));
  assert.ok(matcher('"web docs"')(mdn));
  assert.ok(!matcher('"web docs"')(gh));
  assert.ok(matcher('docs -github')(mdn));
  assert.ok(!matcher('docs -github')(gh));
  assert.ok(matcher('url:mozilla')(mdn));
  assert.ok(!matcher('url:mdn')(mdn));
  assert.ok(matcher('title:mdn')(mdn));
  assert.ok(!matcher('title:github.com')(gh));
});

test('format', () => {
  const tabs = [{ title: 'A [x] "q", b', url: 'https://a.com/' }];
  assert.equal(format(tabs, 'md'), '- [A x "q", b](https://a.com/)');
  assert.equal(format(tabs, 'csv'), 'title,url\n"A [x] ""q"", b","https://a.com/"');
  assert.deepEqual(JSON.parse(format([{ ...tabs[0], pinned: true }], 'json')), [{ title: tabs[0].title, url: 'https://a.com/' }]);
  assert.equal(format([gh, mdn], 'links'), 'https://github.com/docs\nhttps://developer.mozilla.org/');
});

test('parseUrls dedupes', () => {
  assert.deepEqual(parseUrls('see https://a.com/x and <https://a.com/x> or (https://b.com)'), ['https://a.com/x', 'https://b.com']);
});

const tab = url => ({ url, title: 't', pinned: false, group: null });
test('validSessions keeps good sessions', () => {
  const s = { id: 'a', name: 'S', created: 5, auto: false, starred: true, tags: ['work'], groups: { 1: { title: 'g', color: 'red' } }, windows: [{ state: 'normal', left: 1, top: 2, width: 3, height: 4, name: 'Research', tabs: [{ ...tab('https://a.com'), group: 1 }] }] };
  assert.deepEqual(validSessions({ v: 1, sessions: [s] }), [s]);
});
test('validSessions drops bad urls/windows/sessions and coerces fields', () => {
  const out = validSessions({ sessions: [
    { id: 7, name: 3, created: 'x', auto: 1, groups: [], windows: [{ tabs: [tab('javascript:alert(1)'), tab('ftp://f/x'), { url: 5 }] }, { tabs: [tab('data:text/html,hi')] }, { nope: 1 }] },
    { id: 'empty', windows: [{ tabs: [tab('chrome://settings')] }] },
    { id: 'nowin', windows: [] },
    null, 'str',
  ] });
  assert.equal(out.length, 1);
  const [s] = out;
  assert.equal(s.id, '7'); assert.equal(s.name, '3'); assert.equal(s.auto, true);
  assert.ok(Number.isFinite(s.created)); assert.deepEqual(s.groups, {});
  assert.deepEqual(s.windows, [{ state: 'normal', tabs: [tab('ftp://f/x')] }]);
  assert.equal(validSessions({ sessions: [{ windows: [{ tabs: [tab('javascript:void 0')] }] }] }).length, 0);
  assert.equal(typeof validSessions({ sessions: [{ windows: [{ tabs: [tab('file:///x')] }] }] })[0].id, 'string');
});
test('validSessions rejects non-backups', () => {
  for (const d of [null, [], 'x', {}, { sessions: {} }]) assert.throws(() => validSessions(d), /Not a TabKeeper backup/);
});

test('parseOneTab', () => {
  const text = 'https://a.com/ | A\nhttps://b.com/ | B | with | pipes\r\n\r\nhttps://c.com/ | C\nhttps://d.com/\n';
  assert.deepEqual(parseOneTab(text), [
    [{ url: 'https://a.com/', title: 'A' }, { url: 'https://b.com/', title: 'B | with | pipes' }],
    [{ url: 'https://c.com/', title: 'C' }, { url: 'https://d.com/', title: '' }],
  ]);
  assert.deepEqual(parseOneTab('https://a.com/\nhttps://b.com/ hello'), []);
  assert.deepEqual(parseOneTab('just some notes | here'), []);
  assert.deepEqual(parseOneTab('# Notes\n\nSome prose about links.\n- [a](https://a.com)\nhttps://x | y\nMore text here.'), []);
});

test('matcher tag:', () => {
  const t = { ...gh, tags: ['Work', 'reading'] };
  assert.ok(matcher('tag:work')(t));
  assert.ok(!matcher('tag:wor')(t));
  assert.ok(!matcher('tag:work')(gh));
  assert.ok(matcher('-tag:play docs')(t));
  assert.ok(!matcher('-tag:reading')(t));
  assert.ok(matcher('tag:work url:github')(t));
});

test('validSessions tags/starred/window name', () => {
  const [s] = validSessions({ sessions: [{ starred: 'yes', tags: [' a ', 'a', '', 5, 'b', ...Array.from({ length: 30 }, (_, i) => 't' + i)], windows: [{ name: 'x'.repeat(150), tabs: [tab('https://a.com')] }, { name: 7, tabs: [tab('https://b.com')] }] }] });
  assert.equal(s.starred, true);
  assert.equal(s.tags.length, 20); assert.deepEqual(s.tags.slice(0, 3), ['a', 'b', 't0']);
  assert.equal(s.windows[0].name.length, 100); assert.ok(!('name' in s.windows[1]));
  const [d] = validSessions({ sessions: [{ tags: 'nope', windows: [{ tabs: [tab('https://a.com')] }] }] });
  assert.equal(d.starred, false); assert.deepEqual(d.tags, []);
  assert.deepEqual(cleanTags(['x', ' x', 'y ']), ['x', 'y']);
});

const sess = (id, o = {}) => ({ id, name: id, created: 100, auto: false, starred: false, tags: [], groups: {}, windows: [{ state: 'normal', tabs: [tab('https://a.com')] }], ...o });
const m = (s, updated, deleted = false) => ({ id: s.id, updated, deleted, auto: !!s.auto }); // listed metadata (masked)
const none = { push: [], pushDeleted: [], pull: [], deleteLocal: [], skipped: 0 };
const ids = p => ({ push: p.push.map(x => x.id), pushDeleted: p.pushDeleted.map(x => x.id), pull: p.pull.map(x => x.id), deleteLocal: p.deleteLocal, skipped: p.skipped });

test('planSync on listed metadata', () => {
  const a = sess('a', { updated: 200 });
  const p1 = planSync([{ ...a, track: 5 }], [m(a, 150)]); // local newer -> push without track
  assert.deepEqual(ids(p1), { ...none, push: ['a'] });
  assert.equal(p1.push[0].updated, 200); assert.ok(!('track' in JSON.parse(p1.push[0].data)));
  assert.deepEqual(planSync([a], [m(a, 300)]).pull, [{ id: 'a', updated: 300 }]); // remote newer -> pull
  assert.deepEqual(ids(planSync([a], [m(a, 300, true)])), { ...none, deleteLocal: ['a'] }); // remote tombstone newer
  assert.deepEqual(ids(planSync([], [m(a, 200)], [{ id: 'a', t: 250 }])), { ...none, pushDeleted: ['a'] }); // local tombstone newer
  assert.deepEqual(ids(planSync([], [m(a, 300)], [{ id: 'a', t: 250 }])), { ...none, pull: ['a'] }); // remote edit after delete wins
  assert.deepEqual(ids(planSync([], [m(a, 200, true)], [{ id: 'a', t: 250 }])), none);
  assert.deepEqual(ids(planSync([a], [])), { ...none, push: ['a'] }); // local-only
  assert.deepEqual(ids(planSync([], [m(a, 200)])), { ...none, pull: ['a'] }); // remote-only
  assert.deepEqual(ids(planSync([], [m(a, 200, true)])), none);
  assert.deepEqual(ids(planSync([a], [m(a, 200)])), none); // equal
  const b = sess('b'); // no updated -> created
  assert.deepEqual(ids(planSync([b], [m(b, 100)])), none);
  assert.equal(planSync([b], []).push[0].updated, 100);
  assert.deepEqual(ids(planSync([sess('a/b'), sess('big', { name: 'x'.repeat(1e6) })], [])), { ...none, skipped: 2 });
});
test('planSync: keepAuto prune tombstones are device-local', () => {
  const h = sess('h', { auto: true });
  // pruned here, still live remotely (another device keeps it): no remote delete, no re-pull
  assert.deepEqual(ids(planSync([], [m(h, 100)], [{ id: 'h', t: 500, auto: true, prune: true }])), none);
  assert.deepEqual(ids(planSync([], [m(h, 900)], [{ id: 'h', t: 500, auto: true, prune: true }])), none);
  // a user delete of the same snapshot still propagates
  assert.deepEqual(ids(planSync([], [m(h, 100)], [{ id: 'h', t: 500, auto: true }])), { ...none, pushDeleted: ['h'] });
  assert.equal(planPush([], [{ id: 'h', t: 500, auto: true, prune: true }], { h: 100 }).pushDeleted.length, 0);
});
test('planSync syncHistory=false excludes auto snapshots both ways', () => {
  const h = sess('h', { auto: true, updated: 200 }), o = { syncHistory: false };
  assert.deepEqual(planSync([h], [], [], o), none);
  assert.deepEqual(planSync([], [m(h, 300)], [], o), none); // known from listed `auto` without downloading
  assert.deepEqual(planSync([h], [m(h, 300, true)], [], o), none);
  assert.deepEqual(planSync([], [m(h, 100)], [{ id: 'h', t: 200, auto: true }], o), none);
  assert.equal(planSync([h], []).push.length, 1); // default syncs history
  assert.equal(parseRemote({ id: 'h', data: JSON.stringify(h), updated: 300 }, o), null);
});
test('masked-list flow: pull ids, then fetched docs go through parseRemote', () => {
  const a = sess('a'), p = planSync([], [m(a, 300), { id: 'e', updated: 9, deleted: false, auto: false }]);
  assert.deepEqual(p.pull.map(x => x.id), ['a', 'e']);
  const docs = { a: { id: 'a', data: JSON.stringify({ ...a, track: 9 }), updated: 300 }, e: { id: 'e', data: JSON.stringify(sess('e', { windows: [{ tabs: [tab('javascript:alert(1)')] }] })), updated: 9 } };
  const got = p.pull.map(x => parseRemote(docs[x.id]));
  assert.equal(got[0].updated, 300); assert.ok(!('track' in got[0])); assert.equal(got[1], null);
  assert.equal(parseRemote({ id: 'x', data: '{', updated: 1 }), null); // bad JSON
  assert.equal(parseRemote({ id: 'y', data: JSON.stringify(sess('z')), updated: 1 }), null); // id mismatch
});
test('planPush (light sync)', () => {
  const a = sess('a', { updated: 200 }), b = sess('b', { updated: 100 });
  assert.deepEqual(planPush([a, b], [], { a: 150, b: 100 }).push.map(x => x.id), ['a']);
  assert.equal(planPush([a, sess('new')], [], { a: 200 }).needFull, true); // never-synced -> full sync creates it
  assert.deepEqual(planPush([], [{ id: 'a', t: 300 }], { a: 200 }).pushDeleted.map(x => x.id), ['a']);
  assert.equal(planPush([], [{ id: 'a', t: 100 }], { a: 200 }).pushDeleted.length, 0);
  assert.equal(planPush([a], [], { constructor: 1, a: 200 }).needFull, false);
});
test('isCloudReset', () => {
  assert.equal(isCloudReset({ a: 1, b: 2 }, []), true); // everything this device synced is gone
  assert.equal(isCloudReset({ a: 1 }, [{ id: 'x', updated: 5 }]), true); // only other devices' new docs remain
  assert.equal(isCloudReset({ a: 1 }, [{ id: 'a', updated: 1, deleted: true }]), false); // tombstone docs persist
  assert.equal(isCloudReset({}, []), false); // never synced: first sync
});
