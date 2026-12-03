import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matcher, format, parseUrls, validSessions, parseOneTab, cleanTags } from './parse.js';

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
