// Integrationstest mot riktiga GitHub. Kör mot en tillfällig branch:
//   GH_TOKEN=... TEST_BRANCH=data-test-xyz node --test tests/github-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubStore } from '../js/store.js';

const token = process.env.GH_TOKEN;
const branch = process.env.TEST_BRANCH;
const cfg = { owner: 'niklas-here', repo: '5-kamp', branch, token };

test('GitHubStore: läsning, samtidiga skrivningar och borttag', { skip: !token || !branch }, async () => {
  const a = new GitHubStore(cfg);
  const b = new GitHubStore(cfg);

  assert.equal(await a.poll(), true, 'första hämtningen ska ge data');
  assert.equal(a.getState().games.length, 0);
  assert.equal(await a.poll(), false, 'oförändrad branch ska ge 304');

  await a.saveGame({ id: 'pil-test', name: 'Pilkastning', emoji: '🎯', type: 'points' }, 'test: gren');

  // Två telefoner skapar spelare samtidigt.
  await Promise.all([
    a.savePlayer({ id: 'asa-test', name: 'Åsa Öberg', emoji: '🦄', color: '#ff4fa3' }, 'test: spelare 1'),
    b.savePlayer({ id: 'bo-test', name: 'Bo', emoji: '🐸', color: '#b6ff3b' }, 'test: spelare 2'),
  ]);

  // Två telefoner skriver till samma spelarfil samtidigt, i olika grenar.
  await Promise.all([
    a.saveResult('asa-test', 'pil-test', 42.5, { message: 'test: resultat 1' }),
    b.saveResult('asa-test', 'annan-test', 7, { message: 'test: resultat 2' }),
  ]);

  const c = new GitHubStore(cfg);
  await c.poll();
  const st = c.getState();
  assert.deepEqual(st.games.map((g) => g.id), ['pil-test']);
  const asa = st.players.find((p) => p.id === 'asa-test');
  assert.ok(asa, 'Åsa ska finnas');
  assert.equal(asa.name, 'Åsa Öberg');
  assert.equal(asa.emoji, '🦄');
  assert.equal(asa.results['pil-test'].value, 42.5);
  assert.equal(asa.results['annan-test'].value, 7, 'båda samtidiga resultaten ska finnas kvar');
  assert.ok(st.players.find((p) => p.id === 'bo-test'), 'Bo ska finnas');

  await c.deleteResult('asa-test', 'annan-test', 'test: ta bort resultat');
  await c.deletePlayer('bo-test', 'test: ta bort spelare');
  const d = new GitHubStore(cfg);
  await d.poll();
  const st2 = d.getState();
  assert.equal(st2.players.length, 1);
  assert.equal(st2.players[0].results['annan-test'], undefined);
});
