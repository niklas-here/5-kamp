// Ren poänglogik utan DOM, så att den går att testa i Node.

export const TYPES = {
  points: { label: 'Poäng', rule: 'Högst poäng vinner', short: 'Högst vinner', icon: '⭐' },
  time: { label: 'Tid', rule: 'Snabbast tid vinner', short: 'Snabbast vinner', icon: '⏱️' },
  placement: { label: 'Placering', rule: 'Bäst placering vinner', short: 'Lägst vinner', icon: '🏅' },
};

// Negativt om a är bättre än b.
export function compareValues(type, a, b) {
  return type === 'points' ? b - a : a - b;
}

export function hasResult(player, gameId) {
  const r = player.results && player.results[gameId];
  return !!r && typeof r.value === 'number' && Number.isFinite(r.value);
}

// Grenpoäng: med P spelare får 1:an P poäng, 2:an P-1 och så vidare.
// Delad placering ger samma poäng. Ej spelat ger 0.
export function pointsForRank(rank, playerCount) {
  return Math.max(0, playerCount - rank + 1);
}

export function rankGame(game, players) {
  const P = players.length;
  const entries = [];
  const missing = [];
  for (const p of players) {
    if (hasResult(p, game.id)) entries.push({ player: p, value: p.results[game.id].value, at: p.results[game.id].at });
    else missing.push(p);
  }
  entries.sort((a, b) => compareValues(game.type, a.value, b.value) || a.player.name.localeCompare(b.player.name, 'sv'));
  let rank = 0;
  entries.forEach((e, i) => {
    if (i === 0 || compareValues(game.type, entries[i - 1].value, e.value) !== 0) rank = i + 1;
    e.rank = rank;
    e.points = pointsForRank(rank, P);
  });
  return {
    game,
    entries,
    missing,
    playedCount: entries.length,
    complete: P > 0 && missing.length === 0,
  };
}

export function computeStandings(state) {
  const { players, games } = state;
  const tables = new Map();
  const rows = new Map(players.map((p) => [p.id, {
    player: p, total: 0, played: 0, firsts: 0, places: [], perGame: {},
  }]));
  for (const g of games) {
    const t = rankGame(g, players);
    tables.set(g.id, t);
    for (const e of t.entries) {
      const row = rows.get(e.player.id);
      row.total += e.points;
      row.played += 1;
      if (e.rank === 1) row.firsts += 1;
      row.places.push(e.rank);
      row.perGame[g.id] = { rank: e.rank, points: e.points, value: e.value, provisional: !t.complete };
    }
  }
  const list = [...rows.values()];
  for (const r of list) r.places.sort((a, b) => a - b);
  const cmp = (a, b) => b.total - a.total || b.firsts - a.firsts || comparePlaces(a.places, b.places);
  list.sort((a, b) => cmp(a, b) || a.player.name.localeCompare(b.player.name, 'sv'));
  list.forEach((r, i) => {
    r.rank = i > 0 && cmp(list[i - 1], r) === 0 ? list[i - 1].rank : i + 1;
  });
  const possible = players.length * games.length;
  const entered = list.reduce((s, r) => s + r.played, 0);
  return {
    tables,
    standings: list,
    byId: new Map(list.map((r) => [r.player.id, r])),
    entered,
    possible,
    complete: possible > 0 && entered === possible && games.length >= (state.plannedEvents || 0),
  };
}

// Fler bra placeringar vinner vid lika totalpoäng.
function comparePlaces(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? Infinity;
    const y = b[i] ?? Infinity;
    if (x !== y) return x - y;
  }
  return 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function dataSignature(state) {
  return JSON.stringify([
    state.plannedEvents,
    state.games.map((g) => [g.id, g.type, g.name, g.emoji]),
    state.players.map((p) => [p.id, p.name, p.emoji, p.color, Object.entries(p.results || {}).map(([k, v]) => [k, v.value]).sort()]),
  ]);
}

// Monte Carlo: spelar klart turneringen många gånger. Resultat som saknas
// slumpas utifrån hur spelaren presterat hittills (lite bättre än snittet
// om man varit bra). Grenar som är planerade men inte skapade räknas med.
export function simulate(state, { iterations = 4000, sd = 0.3 } = {}) {
  const { players, games } = state;
  const N = players.length;
  const out = new Map();
  if (N === 0) return { odds: out, iterations: 0, unknown: 0 };

  const idx = new Map(players.map((p, i) => [p.id, i]));
  const tables = games.map((g) => rankGame(g, players));

  // Styrka: snittpercentil i spelade grenar, dragen mot 0,5.
  const sum = new Float64Array(N);
  const cnt = new Float64Array(N);
  for (const t of tables) {
    const n = t.playedCount;
    for (const e of t.entries) {
      const i = idx.get(e.player.id);
      sum[i] += n > 1 ? (n - e.rank) / (n - 1) : 0.5;
      cnt[i] += 1;
    }
  }
  // Formen påverkar måttligt: max ±0,25 och svagt med få resultat,
  // eftersom pilkastning säger lite om hur snabb man är i en bana.
  const K = 2;
  const mu = Array.from({ length: N }, (_, i) => {
    if (!cnt[i]) return 0.5;
    const avg = sum[i] / cnt[i];
    return 0.5 + 0.5 * (avg - 0.5) * (cnt[i] / (cnt[i] + K));
  });

  // Förberäkna kända positioner (0..1, högre är bättre).
  const phantom = Math.max(0, (state.plannedEvents || 0) - games.length);
  const gameSpecs = tables.map((t) => {
    const known = new Float64Array(N).fill(NaN);
    const n = t.playedCount;
    for (const e of t.entries) known[idx.get(e.player.id)] = (n - e.rank + 0.5) / n;
    const fixed = new Float64Array(N);
    let firstsFixed = null;
    if (t.complete) {
      for (const e of t.entries) fixed[idx.get(e.player.id)] = e.points;
      firstsFixed = t.entries.filter((e) => e.rank === 1).map((e) => idx.get(e.player.id));
    }
    return { known, complete: t.complete, fixed, firstsFixed };
  });
  for (let k = 0; k < phantom; k++) {
    gameSpecs.push({ known: new Float64Array(N).fill(NaN), complete: false });
  }
  const unknown = gameSpecs.reduce((s, g) => s + (g.complete ? 0 : g.known.reduce((c, v) => c + (Number.isNaN(v) ? 1 : 0), 0)), 0);

  const seed = hashString(dataSignature(state));
  const rnd = mulberry32(seed);
  let spare = null;
  const gauss = () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let u = 0;
    while (u === 0) u = rnd();
    const v = rnd();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };

  const iters = unknown === 0 ? 1 : iterations;
  const wins = new Float64Array(N);
  const podium = new Float64Array(N);
  const rankSum = new Float64Array(N);
  const totals = new Float64Array(N);
  const firsts = new Float64Array(N);
  const s = new Float64Array(N);
  const order = Array.from({ length: N }, (_, i) => i);

  for (let it = 0; it < iters; it++) {
    totals.fill(0);
    firsts.fill(0);
    for (const g of gameSpecs) {
      if (g.complete) {
        for (let i = 0; i < N; i++) totals[i] += g.fixed[i];
        for (const i of g.firstsFixed) firsts[i] += 1;
        continue;
      }
      for (let i = 0; i < N; i++) {
        const k = g.known[i];
        s[i] = Number.isNaN(k) ? mu[i] + sd * gauss() : k;
      }
      order.sort((a, b) => s[b] - s[a]);
      let rank = 0;
      for (let j = 0; j < N; j++) {
        if (j === 0 || s[order[j]] !== s[order[j - 1]]) rank = j + 1;
        totals[order[j]] += N - rank + 1;
        if (rank === 1) firsts[order[j]] += 1;
      }
    }
    // Totalplacering med samma särskiljning som tabellen (fler grensegrar först).
    order.sort((a, b) => totals[b] - totals[a] || firsts[b] - firsts[a]);
    let rank = 0;
    let winners = 0;
    for (let j = 0; j < N; j++) {
      const i = order[j];
      if (j === 0 || totals[i] !== totals[order[j - 1]] || firsts[i] !== firsts[order[j - 1]]) rank = j + 1;
      if (rank === 1) winners++;
      if (rank <= 3) podium[i] += 1;
      rankSum[i] += rank;
    }
    for (let j = 0; j < winners; j++) wins[order[j]] += 1 / winners;
  }

  players.forEach((p, i) => {
    out.set(p.id, {
      win: wins[i] / iters,
      podium: podium[i] / iters,
      expectedRank: rankSum[i] / iters,
      strength: mu[i],
    });
  });
  return { odds: out, iterations: iters, unknown, phantom };
}

// Svenska ordningstal: 1:a, 2:a, 3:e, 11:e, 21:a
export function ordinal(n) {
  const last = n % 10;
  const lastTwo = n % 100;
  const suffix = (last === 1 || last === 2) && lastTwo !== 11 && lastTwo !== 12 ? 'a' : 'e';
  return `${n}:${suffix}`;
}

export function formatNumber(v, maxDecimals = 2) {
  const r = Math.round(v * 10 ** maxDecimals) / 10 ** maxDecimals;
  return r.toLocaleString('sv-SE', { maximumFractionDigits: maxDecimals }).replace(/−/g, '-');
}

export function formatTime(sec) {
  const total = Math.round(sec * 100) / 100;
  const m = Math.floor(total / 60);
  const rest = Math.round((total - m * 60) * 100) / 100;
  const whole = Math.floor(rest);
  const hund = Math.round((rest - whole) * 100);
  const frac = hund ? ',' + String(hund).padStart(2, '0').replace(/0$/, '') : '';
  if (m > 0) return `${m}:${String(whole).padStart(2, '0')}${frac}`;
  return `${whole}${frac} s`;
}

export function formatValue(type, v) {
  if (v === undefined || v === null || Number.isNaN(v)) return '–';
  if (type === 'time') return formatTime(v);
  if (type === 'placement') return ordinal(v) + ' plats';
  return `${formatNumber(v)} p`;
}

export function parseNumber(str) {
  if (str === undefined || str === null) return NaN;
  const s = String(str).trim().replace(/\s/g, '').replace(',', '.');
  if (s === '' || !/^-?\d*\.?\d*$/.test(s) || s === '.' || s === '-') return NaN;
  return Number(s);
}

// Tid från minut- och sekundfält. Tomma minuter räknas som 0.
export function parseTime(minStr, secStr) {
  const m = String(minStr ?? '').trim() === '' ? 0 : parseNumber(minStr);
  const s = String(secStr ?? '').trim() === '' ? 0 : parseNumber(secStr);
  if (Number.isNaN(m) || Number.isNaN(s) || m < 0 || s < 0 || !Number.isInteger(m)) return NaN;
  const total = Math.round((m * 60 + s) * 100) / 100;
  return total > 0 ? total : NaN;
}
