import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rankGame, computeStandings, simulate, ordinal, formatTime, formatValue, parseNumber, parseTime,
} from '../js/scoring.js';

const P = (id, results = {}) => ({ id, name: id, results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { value: v }])) });

test('poäng: högst vinner och delad placering ger samma poäng', () => {
  const g = { id: 'g', type: 'points' };
  const t = rankGame(g, [P('a', { g: 10 }), P('b', { g: 30 }), P('c', { g: 10 }), P('d')]);
  assert.deepEqual(t.entries.map((e) => [e.player.id, e.rank, e.points]), [['b', 1, 4], ['a', 2, 3], ['c', 2, 3]]);
  assert.equal(t.complete, false);
  assert.deepEqual(t.missing.map((p) => p.id), ['d']);
});

test('tid och placering: lägst vinner', () => {
  const tt = rankGame({ id: 't', type: 'time' }, [P('a', { t: 61.2 }), P('b', { t: 59.9 })]);
  assert.equal(tt.entries[0].player.id, 'b');
  const pt = rankGame({ id: 'p', type: 'placement' }, [P('a', { p: 3 }), P('b', { p: 1 })]);
  assert.equal(pt.entries[0].player.id, 'b');
  assert.equal(pt.complete, true);
});

test('totalställning summerar och särskiljer på grensegrar', () => {
  const state = {
    plannedEvents: 2,
    games: [{ id: 'g1', type: 'points' }, { id: 'g2', type: 'points' }],
    players: [P('a', { g1: 10, g2: 1 }), P('b', { g1: 5, g2: 5 }), P('c', { g1: 1, g2: 3 })],
  };
  const s = computeStandings(state);
  // a: 3+1=4, b: 2+3=5, c: 1+2=3
  assert.deepEqual(s.standings.map((r) => [r.player.id, r.total, r.rank]), [['b', 5, 1], ['a', 4, 2], ['c', 3, 3]]);
  assert.equal(s.complete, true);
});

test('lika total delar placering om allt är lika', () => {
  const state = { plannedEvents: 1, games: [{ id: 'g', type: 'points' }], players: [P('a', { g: 1 }), P('b', { g: 1 })] };
  const s = computeStandings(state);
  assert.deepEqual(s.standings.map((r) => r.rank), [1, 1]);
});

test('simulering: summerar till 100 % och är deterministisk', () => {
  const state = {
    plannedEvents: 5,
    games: [{ id: 'g1', type: 'points' }, { id: 'g2', type: 'time' }],
    players: [P('a', { g1: 10, g2: 40 }), P('b', { g1: 5 }), P('c'), P('d', { g2: 50 })],
  };
  const r1 = simulate(state, { iterations: 2000 });
  const r2 = simulate(state, { iterations: 2000 });
  const sum = [...r1.odds.values()].reduce((s, o) => s + o.win, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `summa ${sum}`);
  assert.deepEqual([...r1.odds.values()], [...r2.odds.values()]);
  assert.ok(r1.odds.get('a').win > r1.odds.get('c').win, 'a bör ha bättre chans än c');
  assert.equal(r1.phantom, 3);
});

test('simulering: avgjord turnering ger ledaren 100 %', () => {
  const state = { plannedEvents: 1, games: [{ id: 'g', type: 'points' }], players: [P('a', { g: 3 }), P('b', { g: 1 })] };
  const r = simulate(state);
  assert.equal(r.odds.get('a').win, 1);
  assert.equal(r.odds.get('b').win, 0);
});

test('formattering och tolkning', () => {
  assert.equal(ordinal(1), '1:a');
  assert.equal(ordinal(2), '2:a');
  assert.equal(ordinal(3), '3:e');
  assert.equal(ordinal(11), '11:e');
  assert.equal(ordinal(12), '12:e');
  assert.equal(ordinal(21), '21:a');
  assert.equal(formatTime(83.45), '1:23,45');
  assert.equal(formatTime(12.5), '12,5 s');
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(9.05), '9,05 s');
  assert.equal(formatValue('points', 12.5), '12,5 p');
  assert.equal(formatValue('placement', 3), '3:e plats');
  assert.equal(parseNumber('12,5'), 12.5);
  assert.equal(parseNumber(' 7 '), 7);
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.ok(Number.isNaN(parseNumber('')));
  assert.equal(parseTime('1', '23,45'), 83.45);
  assert.equal(parseTime('', '9,8'), 9.8);
  assert.ok(Number.isNaN(parseTime('', '')));
  assert.ok(Number.isNaN(parseTime('1,5', '2')));
});
