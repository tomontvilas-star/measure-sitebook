import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const L = require('../logic.js');

const n = (t) => L.parseNumbers(t);

test('plain numerals from Safari', () => {
  assert.deepEqual(n('1200'), [1200]);
  assert.deepEqual(n('1,200 mm'), [1200]);
  assert.deepEqual(n('1200mm'), [1200]);
  assert.deepEqual(n('1200 millimetres'), [1200]);
  assert.deepEqual(n('It is 1198.'), [1198]);
  assert.deepEqual(n('0'), [0]);
  assert.deepEqual(n('5'), [5]);
  assert.deepEqual(n('1200.5'), [1200.5]);
});

test('number words', () => {
  assert.deepEqual(n('twelve hundred'), [1200]);
  assert.deepEqual(n('one thousand two hundred and ten'), [1210]);
  assert.deepEqual(n('a thousand and five'), [1005]);
  assert.deepEqual(n('two thousand one hundred'), [2100]);
  assert.deepEqual(n('nine hundred ninety-five'), [995]);
  assert.deepEqual(n('twelve hundred and five'), [1205]);
  assert.deepEqual(n('zero'), [0]);
  assert.deepEqual(n('nought'), [0]);
  assert.deepEqual(n('ten'), [10]);
  assert.deepEqual(n('fifteen'), [15]);
});

test('builder shorthand and digit-by-digit', () => {
  assert.deepEqual(n('twelve ten'), [1210]);
  assert.deepEqual(n('twelve oh five'), [1205]);
  assert.deepEqual(n('one two one zero'), [1210]);
  assert.deepEqual(n('nine fifty'), [950]);
  assert.deepEqual(n('twenty one ten'), [2110]);
  assert.deepEqual(n('12 10'), [1210]);
});

test('accent-style mishearings', () => {
  assert.deepEqual(n('one tousand two hundret'), [1200]);
  assert.deepEqual(n('tree hundred'), [300]);
  assert.deepEqual(n('twelve hundred and tree'), [1203]);
  assert.deepEqual(n('tirteen hundred'), [1300]);
});

test('"to"/"for" next to numerals are words, not numbers', () => {
  assert.deepEqual(n('top width to 1200'), [1200]);
  assert.deepEqual(n('for 1200'), [1200]);
});

test('decimal', () => {
  assert.deepEqual(n('twelve hundred point five'), [1200.5]);
});

test('unnamed number goes to the current field', () => {
  const u = L.parseUtterance('1200', { field: 'wTop' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['wTop', 1200]]);
});

test('named measurements queue in order', () => {
  const u = L.parseUtterance('top 1200 middle 1205 bottom 1198', { field: 'wTop' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['wTop', 1200], ['wMid', 1205], ['wBot', 1198]]);
});

test('named with dimension words and mishearings', () => {
  const u = L.parseUtterance('left height 2100, centre height 2095 and right height 2102', { field: 'hL' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['hL', 2100], ['hC', 2095], ['hR', 2102]]);
  const v = L.parseUtterance('button with twelve oh five', { field: 'wTop' });
  assert.deepEqual(v.items.map((x) => [x.field, x.value]), [['wBot', 1205]]);
  const w = L.parseUtterance('middle height 2000', { field: 'wTop' });
  assert.deepEqual(w.items.map((x) => [x.field, x.value]), [['hC', 2000]]);
});

test('allowances: named, zero, ambiguous', () => {
  let u = L.parseUtterance('width allowance 10', { field: 'wTop' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['aW', 10]]);
  u = L.parseUtterance('height allowance zero', { field: 'wTop' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['aH', 0]]);
  u = L.parseUtterance('allowance for height 5', { field: 'wTop' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['aH', 5]]);
  u = L.parseUtterance('allowance 10', { field: 'wTop' });
  assert.equal(u.items.length, 0);
  assert.equal(u.ambiguous, true);
  u = L.parseUtterance('allowance 10', { field: 'aW' });
  assert.deepEqual(u.items.map((x) => [x.field, x.value]), [['aW', 10]]);
});

test('commands only when no number', () => {
  assert.equal(L.parseUtterance('skip', { field: 'wTop' }).command, 'skip');
  assert.equal(L.parseUtterance('stop', { field: 'wTop' }).command, 'pause');
  assert.equal(L.parseUtterance('say again', { field: 'wTop' }).command, 'repeat');
  assert.equal(L.parseUtterance('next 1200', { field: 'wTop' }).command, null);
});

test('confirm replies', () => {
  const p = { field: 'wTop', value: 1200 };
  for (const t of ['yes', 'Yeah', 'yep', 'correct', "that's right", 'ok', 'grand', 'taip', 'Yes 1200'])
    assert.equal(L.parseConfirm(t, p).intent, 'yes', t);
  for (const t of ['no', 'nope', 'wrong', 'ne'])
    assert.equal(L.parseConfirm(t, p).intent, 'no', t);
  assert.deepEqual(L.parseConfirm("no, it's 1210", p), { intent: 'correct', value: 1210 });
  assert.deepEqual(L.parseConfirm('no twelve ten', p), { intent: 'correct', value: 1210 });
  assert.deepEqual(L.parseConfirm('1210', p), { intent: 'correct', value: 1210 });
  assert.deepEqual(L.parseConfirm('yes 1210', p), { intent: 'correct', value: 1210 });
  assert.deepEqual(L.parseConfirm('no top is 1205', p), { intent: 'correct', value: 1205 });
  assert.equal(L.parseConfirm('not sure', p).intent, 'unclear');
  assert.equal(L.parseConfirm('mmm', p).intent, 'unclear');
  assert.equal(L.parseConfirm('say again', p).intent, 'command');
  assert.equal(L.parseConfirm('no middle is 1205', p).intent, 'named');
});

test('zero needs its own confirmation like any number', () => {
  const p = { field: 'aW', value: 0 };
  assert.equal(L.parseConfirm('yes', p).intent, 'yes');
  assert.deepEqual(L.parseConfirm('no 5', p), { intent: 'correct', value: 5 });
});

test('read-back is short', () => {
  assert.equal(L.readback('wTop', 1200), 'Top width, 1200 millimetres. Correct?');
  assert.equal(L.readback('aW', 0), 'Width allowance, 0 millimetres. Correct?');
  assert.match(L.readback('wTop', 12), /^Check this\./);
  assert.equal(L.readback('hC', 2095.5), 'Centre height, 2095 point 5 millimetres. Correct?');
});

const conf = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v, confirmed: true }]));

test('workshop size = smallest confirmed minus allowance once', () => {
  const w = L.workshop(conf({ wTop: 1200, wMid: 1198, wBot: 1205, hL: 2100, hC: 2095, hR: 2102, aW: 10, aH: 5 }));
  assert.equal(w.width.value, 1188);
  assert.equal(w.width.minKey, 'wMid');
  assert.equal(w.height.value, 2090);
  assert.equal(w.width.spread, 7);
});

test('missing allowance never defaults to zero', () => {
  const w = L.workshop(conf({ wTop: 1200, wMid: 1198, wBot: 1205 }));
  assert.equal(w.width.ok, false);
  assert.equal(w.width.value, null);
  assert.deepEqual(w.width.missing, ['aW']);
});

test('zero allowance is allowed once confirmed', () => {
  const w = L.workshop(conf({ wTop: 1200, wMid: 1198, wBot: 1205, aW: 0 }));
  assert.equal(w.width.value, 1198);
});

test('unconfirmed values do not count', () => {
  const v = conf({ wTop: 1200, wMid: 1198, aW: 10 });
  v.wBot = { value: 900, confirmed: false };
  const w = L.workshop(v);
  assert.equal(w.width.ok, false);
  assert.deepEqual(w.width.missing, ['wBot']);
});

test('next unconfirmed field wraps and ends', () => {
  assert.equal(L.nextUnconfirmed({}, 'wTop', 'full'), 'wMid');
  assert.equal(L.nextUnconfirmed({}, null, 'full'), 'wTop');
  assert.equal(L.nextUnconfirmed(conf({ wMid: 1, wBot: 1, hL: 1, hC: 1, hR: 1, aW: 1, aH: 1 }), 'wTop', 'full'), 'wTop');
  assert.equal(L.nextUnconfirmed(conf({ wTop: 1, wMid: 1, wBot: 1, hL: 1, hC: 1, hR: 1, aW: 1, aH: 1 }), 'wTop', 'full'), null);
  assert.equal(L.nextUnconfirmed(conf({ wTop: 1 }), 'wTop', 'quick'), 'wBot');
  assert.equal(L.nextUnconfirmed(conf({ wTop: 1, wBot: 1, hL: 1, hR: 1, aW: 0, aH: 0 }), 'aH', 'quick'), null);
  assert.equal(L.nextUnconfirmed({}, null, 'quick'), 'hL');
  assert.equal(L.nextUnconfirmed(conf({ hL: 1 }), 'hL', 'quick'), 'hR');
});

test('confirmValue rejects junk and does not mutate', () => {
  const v = {};
  const out = L.confirmValue(v, 'wTop', 1200);
  assert.equal(v.wTop, undefined);
  assert.equal(out.wTop.value, 1200);
  assert.throws(() => L.confirmValue(v, 'wTop', NaN));
  assert.throws(() => L.confirmValue(v, 'wTop', -1));
  assert.throws(() => L.confirmValue(v, 'nope', 1));
});

test('backup validation keeps good data and drops junk', () => {
  const r = L.validateBackup({ surveys: [{ id: 's1', name: 'Job', openings: [{ id: 'o1', label: 'W1', context: 'frame', values: { wTop: { value: 1200, confirmed: true }, bad: { value: 1 }, wMid: { value: 'x' } } }] }] });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.surveys[0].openings[0].values), ['wTop']);
  assert.equal(r.surveys[0].openings[0].context, 'frame');
  assert.equal(L.validateBackup({}).ok, false);
});

test('quick mode: 2 widths + 2 heights', () => {
  const q = (t, f) => L.parseUtterance(t, { field: f, mode: 'quick' });
  const it = (t, f) => q(t, f).items.map((x) => [x.field, x.value]);
  assert.deepEqual(it('1200', 'wTop'), [['wTop', 1200]]);
  assert.deepEqual(it('1200 1198', 'wTop'), [['wTop', 1200], ['wBot', 1198]]);
  assert.deepEqual(it('left 2100 right 2102 top 1200 bottom 1198', 'hL'), [['hL', 2100], ['hR', 2102], ['wTop', 1200], ['wBot', 1198]]);
  assert.deepEqual(it('2100 2102 1200 1198', 'hL'), [['hL', 2100], ['hR', 2102], ['wTop', 1200], ['wBot', 1198]]);
  assert.deepEqual(it('width 1198', 'wBot'), [['wBot', 1198]]);
  assert.equal(it('middle 1200', 'wTop').length, 0);
  assert.deepEqual(it('width allowance 10', 'wTop'), [['aW', 10]]);
  const w = L.workshop(conf({ wTop: 1200, wBot: 1198, hL: 2100, hR: 2102, aW: 10, aH: 5 }), 'quick');
  assert.equal(w.width.value, 1188); assert.equal(w.height.value, 2095);
  assert.equal(L.workshop(conf({ wTop: 1200, wBot: 1198, hL: 2100, hR: 2102 }), 'quick').width.ok, false);
  assert.equal(L.parseConfirm('no left is 2100', { field: 'wTop', value: 1200, mode: 'quick' }).intent, 'named');
});

test('full mode: bare "width" only fills the width you are on', () => {
  const f = (t, fld) => L.parseUtterance(t, { field: fld, mode: 'full' });
  assert.deepEqual(f('width 1200', 'wMid').items.map((x) => [x.field, x.value]), [['wMid', 1200]]);
  assert.equal(f('width 1200', 'hL').items.length, 0);
  assert.equal(f('width 1200', 'hL').ambiguous, true);
});

test('read-back with note', () => {
  assert.equal(L.readback('aW', 10, 'same as last'), 'Width allowance, 10 millimetres, same as last. Correct?');
});

test('measuring commands', () => {
  assert.deepEqual(L.parseMeasureCommand('next window'), { cmd: 'nextWindow' });
  assert.deepEqual(L.parseMeasureCommand('new door'), { cmd: 'nextWindow' });
  assert.deepEqual(L.parseMeasureCommand('cut it'), { cmd: 'cut' });
  assert.deepEqual(L.parseMeasureCommand('start cutting'), { cmd: 'cut' });
  assert.deepEqual(L.parseMeasureCommand('call it kitchen'), { cmd: 'name', name: 'Kitchen' });
  assert.deepEqual(L.parseMeasureCommand('this is front bedroom 2'), { cmd: 'name', name: 'Front Bedroom 2' });
  assert.equal(L.parseMeasureCommand('1200'), null);
  assert.equal(L.parseMeasureCommand('left 2100'), null);
});

test('cut list: top = top width, sides = heights, exact', () => {
  const ops = [
    { id: 'a', label: 'Kitchen', context: 'opening', values: conf({ hL: 2100, hR: 2102, wTop: 1196, wBot: 1198 }), cuts: { left: 1 } },
    { id: 'b', label: 'Bathroom', context: 'opening', values: conf({ hL: 900 }) },
    { id: 'c', label: 'Door', context: 'leaf', values: conf({ hL: 2000, hR: 2000, wTop: 800 }) }
  ];
  const c = L.cutList(ops);
  assert.deepEqual(c.map((x) => [x.windowLabel, x.piece, x.length, x.cut]), [
    ['Kitchen', 'left', 2100, true], ['Kitchen', 'right', 2102, false], ['Kitchen', 'top', 1196, false],
    ['Bathroom', 'left', 900, false], ['Bathroom', 'right', null, false], ['Bathroom', 'top', null, false]
  ]);
  assert.equal(L.sawSpeech(c[2]), 'Kitchen, top staff bead, 1196, mitre both ends.');
});

test('saw phrases', () => {
  const w = [{ label: 'Kitchen', index: 0 }, { label: 'Front Bedroom', index: 1 }, { label: 'W3', index: 2 }];
  const p = (t) => L.parseSaw(t, w);
  for (const t of ['again', 'repeat', 'what?', 'say again', 'how long']) assert.equal(p(t).cmd, 'repeat', t);
  for (const t of ['cut', 'done', 'next', 'ok', 'got it', 'yes']) assert.equal(p(t).cmd, 'cut', t);
  for (const t of ['back', 'undo', 'go back']) assert.equal(p(t).cmd, 'back', t);
  assert.equal(p("what's left").cmd, 'left');
  assert.equal(p('how many left').cmd, 'left');
  assert.equal(p('which window').cmd, 'which');
  assert.deepEqual(p('top bead'), { cmd: 'piece', piece: 'top', window: null });
  assert.deepEqual(p('right one'), { cmd: 'piece', piece: 'right', window: null });
  assert.deepEqual(p('kitchen top'), { cmd: 'piece', piece: 'top', window: 0 });
  assert.deepEqual(p('bedroom left one'), { cmd: 'piece', piece: 'left', window: 1 });
  assert.deepEqual(p('window 3 head'), { cmd: 'piece', piece: 'top', window: 2 });
  assert.deepEqual(p('window two'), { cmd: 'piece', piece: null, window: 1 });
  assert.equal(p('next window').cmd, 'nextWindow');
  assert.equal(p('stop').cmd, 'stop');
  assert.equal(p('blah blah').cmd, 'none');
});

test('builder-style numbers', () => {
  assert.equal(L.builderSay(2100), 'twenty-one hundred');
  assert.equal(L.builderSay(2104), 'twenty-one oh four');
  assert.equal(L.builderSay(1196), 'eleven ninety-six');
  assert.equal(L.builderSay(1200), 'twelve hundred');
  assert.equal(L.builderSay(950), 'nine fifty');
  assert.equal(L.builderSay(905), 'nine oh five');
  assert.equal(L.builderSay(2000), 'two thousand');
  assert.equal(L.builderSay(10), 'ten');
  assert.equal(L.builderSay(0), 'zero');
  assert.equal(L.builderSay(1200.5), 'twelve hundred point five');
});

test('natural lines keep the exact number', () => {
  for (const r of [0, 0.3, 0.6, 0.9]) assert.match(L.naturalConfirm('hL', 2104, null, r), /twenty-one oh four/i);
  assert.equal(L.naturalConfirm('hL', 2100, null, 0), 'Twenty-one hundred, left side. That right?');
  assert.equal(L.naturalConfirm('aW', 10, 'same as last'), 'Ten again for the width allowance?');
  assert.match(L.naturalConfirm('hL', 12, null, 0), /^Hm, check this\./);
});

test('what goes to the AI', () => {
  for (const t of ['Yes.', 'Left, 2100.', 'No.', '2100', 'twenty one oh four', 'left 2100', 'yes', 'no 2102', 'top width 1196 mm', "it's 1200", 'right side one thousand'])
    assert.equal(L.isSimple(t), true, t);
  for (const t of ['hang on which one am I on', 'no make it twenty one oh two', "right one's a bit out call it 2104", 'say that again please'])
    assert.equal(L.isSimple(t), false, t);
});
