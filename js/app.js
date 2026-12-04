import { GitHubStore, LocalStore } from './store.js?v=1';
import {
  TYPES, computeStandings, simulate, dataSignature, hasResult, ordinal,
  formatValue, formatNumber, parseNumber, parseTime,
} from './scoring.js?v=1';
import { confetti, sound, buzz, unlockAudio, isSoundOn, setSound } from './fx.js?v=1';

// Här bor datan. Appen kan ligga var som helst, datan hamnar alltid här.
const DATA_REPO = { owner: 'niklas-here', repo: '5-kamp', branch: 'data' };
const POLL_MS = 8000;

const PLAYER_EMOJIS = ['😎', '🤠', '🦄', '🐸', '🐯', '🦊', '🐼', '🐵', '🦁', '🐙', '🦖', '🐧', '🐰', '🐻', '🤖', '👽', '👻', '🧙', '🦸', '🥷', '🐲', '🦩', '🐝', '🦈', '🍕', '🌮', '🍦', '🔥', '⚡', '🌈', '💎', '🎸'];
const GAME_EMOJIS = ['🎯', '🎢', '🎡', '🎠', '🎪', '🏀', '⚽', '🎳', '🥏', '🏹', '🔫', '🎮', '🃏', '🎲', '🧩', '🏓', '⛳', '🥤', '🍭', '🌭', '🏃', '🚣', '🎤', '🧠', '💪', '🦆', '🐟', '🏎️', '🔨', '🎈'];
const COLORS = ['#ff4fa3', '#ffd84d', '#3be8ff', '#b6ff3b', '#ff8a3d', '#a78bff', '#ff6b6b', '#2ee59d', '#5b8cff', '#f78fff'];

const CALC_MESSAGES = [
  'Jämför med konkurrenterna...',
  'Räknar på decimalerna...',
  'Frågar Lisebergskaninen om råd...',
  'Simulerar 4 000 framtider...',
  'Kollar om det blev rekord...',
  'Värmer upp poängmaskinen...',
  'Granskar videodomaren...',
];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const app = {
  store: null,
  state: { plannedEvents: 5, games: [], players: [] },
  derived: null,
  sim: null,
  sig: null,
  meId: localStorage.getItem('fk_me'),
  deltas: {},
  loaded: false,
  sync: { status: 'idle', error: null, lastOk: 0 },
  pollTimer: null,
  pollDelay: POLL_MS,
  polling: false,
  sheetOpen: false,
  sheetBusy: false,
  pendingNav: null,
  entry: null,
  draft: null,
  viewDirty: false,
};

// ---------- Hjälpare ----------

const playerById = (id) => app.state.players.find((p) => p.id === id) || null;
const gameById = (id) => app.state.games.find((g) => g.id === id) || null;
const me = () => (app.meId ? playerById(app.meId) : null);
const totalEvents = () => Math.max(app.state.plannedEvents, app.state.games.length);

function setMe(id) {
  app.meId = id || null;
  if (id) localStorage.setItem('fk_me', id);
  else localStorage.removeItem('fk_me');
}

function makeId(name, fallback) {
  const slug = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || fallback;
  return `${slug}-${Math.random().toString(36).slice(2, 6)}`;
}

function avatar(p, size = 'md') {
  if (!p) return `<span class="av av-${size}">❔</span>`;
  return `<span class="av av-${size}" style="--c:${esc(p.color || '#a78bff')}">${esc(p.emoji || '🙂')}</span>`;
}

function pct(x) {
  if (x === undefined || x === null || Number.isNaN(x)) return '–';
  const v = x * 100;
  if (v <= 0) return '0 %';
  if (v >= 100) return '100 %';
  if (v < 1) return '<1 %';
  if (v > 99) return '>99 %';
  return `${Math.round(v)} %`;
}

function medal(rank) {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `<span class="rank-num">${rank}</span>`;
}

function deltaBadge(id) {
  const d = app.deltas[id];
  if (!d) return '';
  return d > 0 ? `<span class="delta up">▲${d}</span>` : `<span class="delta down">▼${-d}</span>`;
}

function pips(played, total) {
  if (total > 8) return `${played}/${total} grenar`;
  let s = '<span class="pips">';
  for (let i = 0; i < total; i++) s += `<i class="${i < played ? 'on' : ''}"></i>`;
  return `${s}</span>`;
}

function ago(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 45) return 'nyss';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min sedan`;
  if (s < 86400) return `${Math.round(s / 3600)} h sedan`;
  return new Date(t).toLocaleDateString('sv-SE');
}

function valueToInput(v) {
  return formatNumber(v).replace(/\s/g, '');
}

let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, 300);
  }, kind === 'error' ? 4200 : 2600);
}

function shake(el) {
  if (!el) return;
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

// ---------- State ----------

function refreshState() {
  const st = app.store.getState();
  const sig = dataSignature(st);
  if (sig === app.sig) return false;
  app.state = st;
  app.sig = sig;
  app.derived = computeStandings(st);
  app.sim = simulate(st);
  updateDeltas();
  return true;
}

// Pilar för hur placeringen ändrats sedan förra gången datan ändrades.
function updateDeltas() {
  const ranks = {};
  for (const r of app.derived.standings) ranks[r.player.id] = r.rank;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('fk_ranks') || 'null'); } catch { saved = null; }
  if (saved && saved.sig === app.sig) { app.deltas = saved.deltas || {}; return; }
  const deltas = {};
  if (saved && saved.ranks && saved.entered > 0) {
    for (const id of Object.keys(ranks)) {
      if (saved.ranks[id]) deltas[id] = saved.ranks[id] - ranks[id];
    }
  }
  app.deltas = deltas;
  try {
    localStorage.setItem('fk_ranks', JSON.stringify({ sig: app.sig, ranks, deltas, entered: app.derived.entered }));
  } catch { /* spelar ingen roll */ }
}

// ---------- Synk ----------

function schedulePoll(ms) {
  clearTimeout(app.pollTimer);
  if (!app.store || app.store.kind !== 'github') return;
  if (document.visibilityState === 'hidden') return;
  app.pollTimer = setTimeout(doPoll, ms);
}

async function doPoll() {
  if (!app.store || app.store.kind !== 'github' || app.polling) return;
  app.polling = true;
  setSync('syncing');
  try {
    await app.store.poll();
    app.sync.lastOk = Date.now();
    app.pollDelay = POLL_MS;
    setSync('ok');
    const first = !app.loaded;
    app.loaded = true;
    if (refreshState() || first) render();
  } catch (err) {
    console.warn(err);
    app.pollDelay = Math.min(60000, app.pollDelay * 2);
    setSync('error', err);
    if (!app.loaded) {
      if (err.kind === 'auth' || err.kind === 'notfound') {
        renderWelcome(err.kind === 'notfound'
          ? 'Nyckeln kommer inte åt 5-kamp-repot. Kolla att den har tillgång till rätt repo.'
          : err.message);
        app.polling = false;
        return;
      }
      render();
    }
  } finally {
    app.polling = false;
  }
  schedulePoll(app.pollDelay);
}

function setSync(status, err = null) {
  app.sync.status = status;
  app.sync.error = err;
  const el = $('#sync');
  if (!el) return;
  let label = 'Live';
  let cls = 'ok';
  if (app.store && app.store.kind === 'local') { label = 'Demo'; cls = 'demo'; }
  else if (status === 'syncing') { label = app.sync.lastOk ? 'Live' : 'Hämtar'; cls = app.sync.lastOk ? 'ok busy' : 'busy'; }
  else if (status === 'error') {
    cls = 'err';
    label = err && err.kind === 'auth' ? 'Nyckelfel' : err && err.kind === 'rate' ? 'Paus' : 'Offline';
  }
  el.className = `sync ${cls}`;
  el.querySelector('span').textContent = label;
}

// ---------- Rendering ----------

function currentRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, id] = h.split('/');
  return { name: name || 'stallning', id: id ? decodeURIComponent(id) : null };
}

function render() {
  if (!app.store) return;
  document.body.classList.remove('welcome-mode');
  renderHeader();
  renderNav();
  const active = document.activeElement;
  if (active && active.matches('input, textarea, select') && $('#view').contains(active)) {
    app.viewDirty = true;
    return;
  }
  app.viewDirty = false;
  renderView();
}

function renderHeader() {
  const p = me();
  const demo = app.store.kind === 'local';
  $('#top').innerHTML = `
    <div class="top-inner">
      <a class="brand" href="#/"><span class="brand-here">HERE</span><span class="brand-5">5-kamp</span></a>
      <button class="sync" id="sync" data-action="sync" aria-label="Synka nu"><i></i><span>Live</span></button>
      <a class="me-btn" href="#/installningar" aria-label="Inställningar">${p ? avatar(p, 'sm') : '<span class="gear">⚙️</span>'}</a>
    </div>
    ${demo ? '<div class="demo-banner">Demoläge · sparas bara i den här webbläsaren</div>' : ''}`;
  setSync(app.sync.status, app.sync.error);
}

function renderNav() {
  const r = currentRoute().name;
  const active = (names) => (names.includes(r) ? 'active' : '');
  $('#nav').innerHTML = `
    <a href="#/" class="${active(['stallning'])}"><b>🏆</b><span>Ställning</span></a>
    <a href="#/grenar" class="${active(['grenar', 'gren'])}"><b>🎯</b><span>Grenar</span></a>
    <button class="nav-add" data-action="open-entry" aria-label="Lägg in resultat">＋</button>
    <a href="#/spelare" class="${active(['spelare'])}"><b>👥</b><span>Spelare</span></a>
    <a href="#/odds" class="${active(['odds'])}"><b>🔮</b><span>Odds</span></a>`;
}

function renderView() {
  const view = $('#view');
  if (!app.loaded) {
    view.innerHTML = app.sync.status === 'error'
      ? empty('📡', 'Får ingen kontakt', esc(app.sync.error ? app.sync.error.message : 'Försöker igen strax.'), '<button class="btn btn-primary" data-action="sync">Försök igen</button>')
      : `<div class="loading"><div class="spinner"></div><p>Hämtar ställningen...</p></div>`;
    return;
  }
  const r = currentRoute();
  let html;
  switch (r.name) {
    case 'grenar': html = viewGames(); break;
    case 'gren': html = viewGame(r.id); break;
    case 'spelare': html = r.id ? viewPlayer(r.id) : viewPlayers(); break;
    case 'odds': html = viewOdds(); break;
    case 'installningar': html = viewSettings(); break;
    default: html = viewStandings();
  }
  view.innerHTML = html;
}

function empty(icon, title, text, actions = '') {
  return `<div class="empty card"><div class="empty-icon">${icon}</div><h2>${title}</h2><p>${text}</p>${actions}</div>`;
}

// ----- Ställning -----

function viewStandings() {
  const { state, derived } = app;
  const out = [];
  if (!state.players.length) {
    out.push(empty('🎪', 'Inga spelare än', 'Skapa den första spelaren så drar vi igång.', '<button class="btn btn-primary" data-action="new-player">🎉 Skapa spelare</button>'));
    if (!state.games.length) out.push(empty('🎯', 'Inga grenar än', 'Lägg till grenarna, till exempel pilkastning eller ankfiske.', '<button class="btn" data-action="new-game">＋ Ny gren</button>'));
    return out.join('');
  }
  out.push(meCard());
  if (!state.games.length) {
    out.push(empty('🎯', 'Inga grenar än', 'Lägg till första grenen, till exempel pilkastning eller ankfiske.', '<button class="btn btn-primary" data-action="new-game">＋ Ny gren</button>'));
  }
  out.push(progressCard());
  if (derived.entered > 0) out.push(podium());
  out.push(`<div class="list">${derived.standings.map(standingRow).join('')}</div>`);
  out.push(recentFeed());
  out.push(rulesCard());
  return out.join('');
}

function meCard() {
  const p = me();
  if (!p) {
    return `<div class="card who-card">
      <div class="who-text"><b>Vem är du?</b><p>Välj din spelare så ser du din placering och vinstchans direkt.</p></div>
      <div class="btn-row"><button class="btn" data-action="pick-me">Välj spelare</button><button class="btn btn-primary" data-action="new-player">Skapa ny</button></div>
    </div>`;
  }
  const r = app.derived.byId.get(p.id);
  const o = app.sim.odds.get(p.id) || {};
  const left = Math.max(0, totalEvents() - r.played);
  const status = r.played
    ? `Du ligger <b>${ordinal(r.rank)}</b>${app.derived.complete ? '' : ' <span class="tag">just nu</span>'}`
    : 'Du har inte spelat något än';
  return `<div class="card me-card" style="--c:${esc(p.color)}">
    <div class="me-top">${avatar(p, 'lg')}<div><small>Hej ${esc(p.name)}!</small><div class="me-rank">${status}</div></div></div>
    <div class="me-stats">
      <div><b>${r.total}</b><small>poäng</small></div>
      <div><b>${pct(o.win)}</b><small>vinstchans</small></div>
      <div><b>${left}</b><small>${left === 1 ? 'gren kvar' : 'grenar kvar'}</small></div>
    </div>
    <button class="btn btn-primary btn-block" data-action="open-entry" data-player="${esc(p.id)}">➕ Lägg in resultat</button>
  </div>`;
}

function progressCard() {
  const { state, derived } = app;
  const possible = state.players.length * totalEvents();
  const ratio = possible ? derived.entered / possible : 0;
  const title = derived.complete ? '🏁 Slutställning' : derived.entered ? '⏳ Preliminär ställning' : '🚦 Redo för start';
  return `<div class="card progress-card">
    <div class="progress-top"><b>${title}</b><span>${derived.entered} av ${possible} resultat</span></div>
    <div class="bar big"><i style="width:${Math.round(ratio * 100)}%"></i></div>
    <small class="muted">${state.games.length} av ${totalEvents()} grenar skapade${derived.complete ? '' : ' · placeringar är tillfälliga tills alla spelat'}</small>
  </div>`;
}

function podium() {
  const top = app.derived.standings.slice(0, 3);
  const slots = [['left', top[1]], ['center', top[0]], ['right', top[2]]];
  return `<div class="podium">${slots.map(([slot, r]) => (r ? `
    <a class="pod pod-${slot}" href="#/spelare/${encodeURIComponent(r.player.id)}">
      ${r.rank === 1 ? '<span class="crown">👑</span>' : ''}
      ${avatar(r.player, slot === 'center' ? 'xl' : 'lg')}
      <b>${esc(r.player.name)}</b>
      <span class="pod-pts">${r.total} p</span>
      <div class="pod-block">${r.rank}</div>
    </a>` : `<div class="pod pod-${slot} pod-empty"><div class="pod-block"></div></div>`)).join('')}</div>`;
}

function standingRow(r) {
  const o = app.sim.odds.get(r.player.id) || {};
  const isMe = r.player.id === app.meId;
  return `<a class="row ${isMe ? 'is-me' : ''}" href="#/spelare/${encodeURIComponent(r.player.id)}">
    <span class="row-rank">${medal(r.rank)}</span>
    ${avatar(r.player)}
    <span class="row-main"><b>${esc(r.player.name)}${isMe ? ' <em class="you">du</em>' : ''}</b><small>${pips(r.played, totalEvents())}${r.firsts ? ` · ${r.firsts} 🥇` : ''}</small></span>
    ${deltaBadge(r.player.id)}
    <span class="row-score"><b>${r.total}</b><small>poäng</small></span>
    <span class="row-odds" title="Vinstchans">${pct(o.win)}</span>
  </a>`;
}

function recentFeed() {
  const items = [];
  for (const p of app.state.players) {
    for (const [gid, res] of Object.entries(p.results || {})) {
      const g = gameById(gid);
      if (g && res && res.at) items.push({ p, g, res });
    }
  }
  if (!items.length) return '';
  items.sort((a, b) => (b.res.at || '').localeCompare(a.res.at || ''));
  return `<h3 class="sub">Senaste resultaten</h3><div class="feed card">${items.slice(0, 6).map(({ p, g, res }) => `
    <div class="feed-item">${avatar(p, 'sm')}<span class="feed-text"><b>${esc(p.name)}</b> ${formatValue(g.type, res.value)} i ${esc(g.emoji)} ${esc(g.name)}</span><small>${ago(res.at)}</small></div>`).join('')}</div>`;
}

function rulesCard() {
  const n = app.state.players.length;
  return `<details class="card info"><summary>Hur räknas poängen?</summary>
    <p>I varje gren får 1:an lika många poäng som det finns spelare (just nu ${n}). 2:an får en poäng mindre och så vidare. Delad placering ger samma poäng och den som inte spelat en gren får 0 där.</p>
    <p>Flest poäng totalt vinner. Vid lika vinner den med flest grensegrar, sedan flest 2:a-platser.</p>
    <p>Vinstchansen räknas fram genom att datorn spelar klart 5-kampen 4 000 gånger med slumpade resultat för det som saknas. Den som gått bra hittills får lite bättre odds.</p>
  </details>`;
}

// ----- Grenar -----

function viewGames() {
  const { state } = app;
  const planned = totalEvents();
  const minPlanned = Math.max(1, state.games.length);
  return `<div class="page-head"><h1>Grenar</h1><p>${state.games.length} av ${planned} skapade</p></div>
    <div class="card stepper-card">
      <span>Antal grenar i 5-kampen</span>
      <div class="stepper">
        <button class="btn btn-small" data-action="planned" data-d="-1" ${planned <= minPlanned ? 'disabled' : ''} aria-label="Färre">−</button>
        <b>${planned}</b>
        <button class="btn btn-small" data-action="planned" data-d="1" ${planned >= 20 ? 'disabled' : ''} aria-label="Fler">+</button>
      </div>
    </div>
    <div class="list">${state.games.map(gameCard).join('')}</div>
    ${state.games.length < planned ? `<p class="muted center">${planned - state.games.length} ${planned - state.games.length === 1 ? 'gren saknas' : 'grenar saknas'} fortfarande.</p>` : ''}
    <button class="btn btn-primary btn-block" data-action="new-game">＋ Ny gren</button>`;
}

function gameCard(g) {
  const t = app.derived.tables.get(g.id);
  const P = app.state.players.length;
  const leader = t.entries[0];
  return `<a class="game-card" href="#/gren/${encodeURIComponent(g.id)}">
    <span class="game-emoji">${esc(g.emoji)}</span>
    <span class="game-main">
      <b>${esc(g.name)}</b>
      <small>${TYPES[g.type].icon} ${TYPES[g.type].rule}</small>
      <span class="bar"><i style="width:${P ? Math.round((t.playedCount / P) * 100) : 0}%"></i></span>
      <small>${t.complete ? '✅ Alla har spelat' : `${t.playedCount} av ${P} har spelat`}</small>
    </span>
    <span class="game-leader">${leader ? `${avatar(leader.player, 'sm')}<small>${formatValue(g.type, leader.value)}</small>` : '<small>Ingen än</small>'}</span>
  </a>`;
}

function viewGame(id) {
  const g = gameById(id);
  if (!g) return `<a class="back" href="#/grenar">← Grenar</a>${empty('🤷', 'Grenen finns inte', 'Den kan ha tagits bort.')}`;
  const t = app.derived.tables.get(g.id);
  const P = app.state.players.length;
  const rows = t.entries.map((e) => `
    <button class="row ${e.player.id === app.meId ? 'is-me' : ''}" data-action="open-entry" data-game="${esc(g.id)}" data-player="${esc(e.player.id)}">
      <span class="row-rank">${medal(e.rank)}</span>
      ${avatar(e.player)}
      <span class="row-main"><b>${esc(e.player.name)}</b><small>${ago(e.at)}</small></span>
      <span class="row-value">${formatValue(g.type, e.value)}</span>
      <span class="row-score"><b>+${e.points}</b><small>poäng</small></span>
    </button>`).join('');
  return `<a class="back" href="#/grenar">← Grenar</a>
    <div class="hero card">
      <div class="hero-emoji">${esc(g.emoji)}</div>
      <h1>${esc(g.name)}</h1>
      <div class="chips">
        <span class="chip">${TYPES[g.type].icon} ${TYPES[g.type].rule}</span>
        ${t.complete ? '<span class="chip ok">✅ Klar</span>' : t.playedCount ? '<span class="chip warn">⏳ Tillfälliga placeringar</span>' : ''}
      </div>
      <p class="muted">${t.playedCount} av ${P} har spelat</p>
    </div>
    ${t.entries.length ? `<div class="list">${rows}</div>` : empty('⏳', 'Inga resultat än', 'Bli först ut och sätt ribban!')}
    ${t.missing.length ? `<h3 class="sub">Har inte spelat än</h3><div class="chip-list">${t.missing.map((p) => `
      <button class="person-chip" data-action="open-entry" data-game="${esc(g.id)}" data-player="${esc(p.id)}">${avatar(p, 'sm')}<span>${esc(p.name)}</span><b>＋</b></button>`).join('')}</div>` : ''}
    <div class="btn-row">
      <button class="btn btn-primary" data-action="open-entry" data-game="${esc(g.id)}">➕ Lägg in</button>
      <button class="btn" data-action="edit-game" data-id="${esc(g.id)}">✏️ Redigera</button>
    </div>`;
}

// ----- Spelare -----

function viewPlayers() {
  const { players } = app.state;
  return `<div class="page-head"><h1>Spelare</h1><p>${players.length} ${players.length === 1 ? 'deltagare' : 'deltagare'}</p></div>
    <div class="player-grid">
      ${players.map((p) => {
        const r = app.derived.byId.get(p.id);
        const isMe = p.id === app.meId;
        return `<a class="player-tile ${isMe ? 'is-me' : ''}" href="#/spelare/${encodeURIComponent(p.id)}">
          ${isMe ? '<span class="me-tag">Du</span>' : ''}
          ${avatar(p, 'lg')}
          <b>${esc(p.name)}</b>
          <small>${r.played ? `${ordinal(r.rank)} · ${r.total} p` : 'Inte spelat än'}</small>
        </a>`;
      }).join('')}
      <button class="player-tile add" data-action="new-player"><span class="av av-lg add-av">＋</span><b>Ny spelare</b><small>Skapa och välj figur</small></button>
    </div>`;
}

function viewPlayer(id) {
  const p = playerById(id);
  if (!p) return `<a class="back" href="#/spelare">← Spelare</a>${empty('🤷', 'Spelaren finns inte', 'Den kan ha tagits bort.')}`;
  const r = app.derived.byId.get(p.id);
  const o = app.sim.odds.get(p.id) || {};
  const isMe = p.id === app.meId;
  const games = app.state.games.map((g) => {
    const pg = r.perGame[g.id];
    if (pg) {
      return `<button class="row" data-action="open-entry" data-game="${esc(g.id)}" data-player="${esc(p.id)}">
        <span class="game-emoji sm">${esc(g.emoji)}</span>
        <span class="row-main"><b>${esc(g.name)}</b><small>${formatValue(g.type, pg.value)}</small></span>
        <span class="row-place">${medal(pg.rank)}${pg.provisional ? '<i>tillfällig</i>' : ''}</span>
        <span class="row-score"><b>+${pg.points}</b><small>poäng</small></span>
      </button>`;
    }
    return `<button class="row row-missing" data-action="open-entry" data-game="${esc(g.id)}" data-player="${esc(p.id)}">
      <span class="game-emoji sm">${esc(g.emoji)}</span>
      <span class="row-main"><b>${esc(g.name)}</b><small>Inte spelat än</small></span>
      <span class="btn btn-small">Lägg in</span>
    </button>`;
  }).join('');
  return `<a class="back" href="#/spelare">← Spelare</a>
    <div class="hero card" style="--c:${esc(p.color)}">
      ${avatar(p, 'xl')}
      <h1>${esc(p.name)}</h1>
      ${isMe ? '<span class="chip ok">⭐ Det här är du</span>' : `<button class="btn btn-small" data-action="set-me" data-id="${esc(p.id)}">Det här är jag</button>`}
    </div>
    <div class="stat-grid">
      <div class="stat"><small>Placering</small><b>${r.played ? ordinal(r.rank) : '–'}</b><small>av ${app.state.players.length}</small></div>
      <div class="stat"><small>Poäng</small><b>${r.total}</b><small>${r.played} av ${totalEvents()} grenar</small></div>
      <div class="stat"><small>Vinstchans</small><b>${pct(o.win)}</b><small>enligt simuleringen</small></div>
      <div class="stat"><small>Pallchans</small><b>${pct(o.podium)}</b><small>topp 3</small></div>
    </div>
    <h3 class="sub">Grenar</h3>
    ${app.state.games.length ? `<div class="list">${games}</div>` : '<p class="muted">Inga grenar skapade än.</p>'}
    <button class="btn btn-block" data-action="edit-player" data-id="${esc(p.id)}">✏️ Redigera spelare</button>`;
}

// ----- Odds -----

function viewOdds() {
  const { state, sim, derived } = app;
  if (!state.players.length) return empty('🔮', 'Kristallkulan är tom', 'Skapa spelare och lägg in resultat så börjar spådomarna.');
  const rows = state.players.map((p) => ({ p, o: sim.odds.get(p.id), r: derived.byId.get(p.id) }))
    .sort((a, b) => b.o.win - a.o.win || a.o.expectedRank - b.o.expectedRank);
  const max = Math.max(rows[0].o.win, 0.0001);
  const fav = rows[0];
  const decided = sim.unknown === 0 && derived.entered > 0;
  const missing = sim.unknown;
  return `<div class="page-head"><h1>Vem vinner?</h1><p>${decided ? 'Allt är avgjort!' : 'Kristallkulans bästa gissning'}</p></div>
    <div class="card fav-card" style="--c:${esc(fav.p.color)}">
      ${avatar(fav.p, 'xl')}
      <div><small>${decided ? '🏆 Vinnare' : '🔮 Favorit just nu'}</small><h2>${esc(fav.p.name)}</h2><b class="fav-pct">${pct(fav.o.win)}</b></div>
    </div>
    <div class="card odds-list">
      ${rows.map(({ p, o }) => `
        <a class="odds-row" href="#/spelare/${encodeURIComponent(p.id)}">
          ${avatar(p, 'sm')}
          <div class="odds-main">
            <div class="odds-top"><b>${esc(p.name)}</b><span>${pct(o.win)}</span></div>
            <div class="odds-bar"><i style="width:${Math.max(1.5, (o.win / max) * 100)}%;--c:${esc(p.color)}"></i></div>
            <small>Pallplats ${pct(o.podium)} · trolig placering ${formatNumber(o.expectedRank, 1)}</small>
          </div>
        </a>`).join('')}
    </div>
    <p class="muted small">${decided ? 'Inga resultat saknas, så siffrorna är facit.' : `Datorn spelar klart turneringen ${formatNumber(sim.iterations, 0)} gånger. ${missing} resultat saknas${sim.phantom ? ` och ${sim.phantom} ${sim.phantom === 1 ? 'gren är' : 'grenar är'} inte skapade än` : ''}. Den som gått bra hittills antas fortsätta lite bättre än snittet.`}</p>`;
}

// ----- Inställningar -----

function viewSettings() {
  const st = app.store;
  const isGh = st.kind === 'github';
  const p = me();
  const last = app.sync.lastOk ? new Date(app.sync.lastOk).toLocaleTimeString('sv-SE') : 'aldrig';
  return `<div class="page-head"><h1>Inställningar</h1></div>
    <div class="card">
      <h3>Du</h3>
      ${p ? `<div class="me-line">${avatar(p)}<b>${esc(p.name)}</b></div>` : '<p class="muted">Du har inte valt någon spelare.</p>'}
      <button class="btn btn-block" data-action="pick-me">${p ? 'Byt spelare' : 'Välj spelare'}</button>
    </div>
    <div class="card">
      <h3>Ljud</h3>
      <label class="switch"><input type="checkbox" id="sound-toggle" ${isSoundOn() ? 'checked' : ''}><span class="switch-ui"></span><span>Ljudeffekter när resultat avslöjas</span></label>
    </div>
    ${isGh ? `<div class="card">
      <h3>Bjud in fler</h3>
      <p>Länken innehåller nyckeln, så alla som öppnar den kan lägga in resultat. Dela den bara med de som är med i 5-kampen.</p>
      <button class="btn btn-primary btn-block" data-action="share-link">📤 Dela inbjudningslänk</button>
    </div>` : ''}
    <div class="card">
      <h3>Data</h3>
      ${isGh ? `<p>Sparas som JSON-filer i <a href="${esc(st.webUrl)}" target="_blank" rel="noopener">${esc(st.owner)}/${esc(st.repo)}</a> på branchen <code>${esc(st.branch)}</code>. Varje spelare har en egen fil i <code>players/</code> och grenarna ligger i <code>games.json</code>.</p>
      <p class="muted">Senast synkad ${last}${app.sync.status === 'error' && app.sync.error ? ` · <span class="err">${esc(app.sync.error.message)}</span>` : ''}</p>`
      : `<p>Demoläge. Allt sparas bara i den här webbläsaren och syns inte för någon annan.</p>
      <div class="btn-row"><button class="btn" data-action="demo-seed">🎲 Exempeldata</button><button class="btn" data-action="demo-clear">🧹 Töm</button></div>`}
      <button class="btn btn-block btn-ghost" data-action="logout">${isGh ? 'Koppla från den här enheten' : 'Lämna demoläget'}</button>
    </div>
    ${rulesCard()}
    <p class="muted center small">HERE 5-kamp · Liseberg</p>`;
}

// ---------- Ark (modaler) ----------

function openSheet(html, mount) {
  const el = $('#sheet');
  el.innerHTML = `<div class="sheet-panel">${html}</div>`;
  if (!app.sheetOpen) {
    history.pushState({ fkSheet: true }, '');
    app.sheetOpen = true;
  }
  el.hidden = false;
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => el.classList.add('open'));
  if (mount) mount(el);
}

function setSheetContent(html) {
  const panel = $('#sheet .sheet-panel');
  if (panel) panel.innerHTML = html;
}

function closeSheet({ fromPop = false, nav = null } = {}) {
  if (!app.sheetOpen) {
    if (nav) location.hash = nav;
    return;
  }
  app.sheetOpen = false;
  app.sheetBusy = false;
  app.entry = null;
  app.draft = null;
  const el = $('#sheet');
  el.classList.remove('open');
  document.body.classList.remove('sheet-open');
  if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur();
  setTimeout(() => {
    if (!app.sheetOpen) { el.hidden = true; el.innerHTML = ''; }
  }, 260);
  if (!fromPop && history.state && history.state.fkSheet) {
    app.pendingNav = nav;
    history.back();
  } else if (nav) {
    location.hash = nav;
  }
}

window.addEventListener('popstate', () => {
  if (app.sheetOpen) {
    if (app.sheetBusy) {
      history.pushState({ fkSheet: true }, '');
      return;
    }
    closeSheet({ fromPop: true });
  }
  if (app.pendingNav) {
    const n = app.pendingNav;
    app.pendingNav = null;
    location.hash = n;
  }
});

function sheetHead(title) {
  return `<div class="sheet-head"><button class="icon-btn" data-action="close-sheet" aria-label="Stäng">✕</button><h2>${title}</h2><span class="icon-btn ghost"></span></div>`;
}

// ----- Lägg in resultat -----

function openEntry({ gameId = null, playerId = null } = {}) {
  const st = app.state;
  if (!st.players.length) { toast('Skapa en spelare först'); openPlayerSheet(); return; }
  if (!st.games.length) { toast('Skapa en gren först'); openGameSheet(); return; }
  const e = {
    gameId: gameById(gameId) ? gameId : null,
    playerId: playerById(playerId) ? playerId : (me() ? app.meId : null),
    place: null,
    value: NaN,
    prefilled: false,
  };
  if (!e.gameId && st.games.length === 1) e.gameId = st.games[0].id;
  app.entry = e;
  openSheet(entryFormHtml(), () => mountEntry(true));
}

function entryFormHtml() {
  return `${sheetHead('Lägg in resultat')}
    <div class="sheet-body" id="entry-body">
      <section class="step-sec">
        <h3><i>1</i>Vilken gren?</h3>
        <div class="pick-grid pick-games">${app.state.games.map((g) => `
          <button class="pick" data-action="entry-game" data-id="${esc(g.id)}">
            <span class="pick-emoji">${esc(g.emoji)}</span>
            <span class="pick-text"><b>${esc(g.name)}</b><small>${TYPES[g.type].label}</small></span>
          </button>`).join('')}</div>
      </section>
      <section class="step-sec" id="e-players-sec">
        <h3><i>2</i>Vem?</h3>
        <div class="pick-grid pick-players" id="e-players"></div>
      </section>
      <section class="step-sec" id="e-value-sec">
        <h3><i>3</i>Resultat <small id="e-rule"></small></h3>
        <div id="e-value"></div>
        <div class="hint" id="e-hint"></div>
      </section>
    </div>
    <div class="sheet-foot"><button class="btn btn-primary btn-xl btn-block" id="e-submit" data-action="entry-submit" disabled>🚀 Skicka in</button></div>`;
}

function mountEntry(initial = false) {
  renderEntryGames();
  renderEntryPlayers();
  renderEntryValue();
  prefillEntry(true);
  validateEntry();
  const e = app.entry;
  if (initial && e.gameId && e.playerId) focusEntryInput();
}

function renderEntryGames() {
  for (const b of $$('[data-action="entry-game"]')) b.classList.toggle('sel', b.dataset.id === app.entry.gameId);
}

function renderEntryPlayers() {
  const e = app.entry;
  const g = gameById(e.gameId);
  $('#e-players').innerHTML = app.state.players.map((p) => {
    const done = g && hasResult(p, g.id);
    return `<button class="pick pick-p ${p.id === e.playerId ? 'sel' : ''}" data-action="entry-player" data-id="${esc(p.id)}">
      ${avatar(p, 'md')}
      <b>${esc(p.name)}</b>
      ${done ? `<small class="done">✓ ${formatValue(g.type, p.results[g.id].value)}</small>` : ''}
    </button>`;
  }).join('');
}

function renderEntryValue() {
  const e = app.entry;
  const g = gameById(e.gameId);
  const box = $('#e-value');
  $('#e-rule').textContent = g ? `· ${TYPES[g.type].rule}` : '';
  e.place = null;
  if (!g) { box.innerHTML = '<p class="muted">Välj gren först.</p>'; return; }
  if (g.type === 'points') {
    box.innerHTML = `<label class="big-input"><input id="v-points" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="0" aria-label="Poäng"><span class="unit">poäng</span></label>`;
  } else if (g.type === 'time') {
    box.innerHTML = `<div class="time-input">
      <label class="t-min"><input id="v-min" type="text" inputmode="numeric" autocomplete="off" enterkeyhint="next" placeholder="0" aria-label="Minuter"><span>min</span></label>
      <b>:</b>
      <label class="t-sec"><input id="v-sec" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="00,00" aria-label="Sekunder"><span>sek</span></label>
    </div>`;
  } else {
    const n = Math.max(8, app.state.players.length);
    box.innerHTML = `<div class="place-grid">${Array.from({ length: n }, (_, i) => `<button class="place" data-action="entry-place" data-n="${i + 1}">${ordinal(i + 1)}</button>`).join('')}</div>`;
  }
}

function entryInputsEmpty() {
  return $$('#e-value input').every((i) => !i.value.trim()) && app.entry.place == null;
}

function setEntryInputs(g, v) {
  if (g.type === 'points') {
    const i = $('#v-points');
    if (i) i.value = v == null ? '' : valueToInput(v);
  } else if (g.type === 'time') {
    const mi = $('#v-min');
    const si = $('#v-sec');
    if (!mi || !si) return;
    if (v == null) { mi.value = ''; si.value = ''; return; }
    const m = Math.floor(v / 60);
    mi.value = m ? String(m) : '';
    si.value = valueToInput(Math.round((v - m * 60) * 100) / 100);
  } else {
    app.entry.place = v == null ? null : v;
    for (const b of $$('[data-action="entry-place"]')) b.classList.toggle('sel', Number(b.dataset.n) === v);
  }
}

// Fyll i befintligt resultat, men skriv aldrig över något användaren själv skrivit.
function prefillEntry(force = false) {
  const e = app.entry;
  const g = gameById(e.gameId);
  const p = playerById(e.playerId);
  if (!g) return;
  if (!force && !e.prefilled && !entryInputsEmpty()) return;
  if (force && !entryInputsEmpty()) return;
  const existing = p && hasResult(p, g.id) ? p.results[g.id].value : null;
  setEntryInputs(g, existing);
  e.prefilled = existing != null;
}

function readEntryValue() {
  const g = gameById(app.entry.gameId);
  if (!g) return NaN;
  if (g.type === 'points') return parseNumber($('#v-points') && $('#v-points').value);
  if (g.type === 'time') return parseTime($('#v-min') && $('#v-min').value, $('#v-sec') && $('#v-sec').value);
  return app.entry.place == null ? NaN : app.entry.place;
}

function validateEntry() {
  const e = app.entry;
  if (!e) return false;
  const g = gameById(e.gameId);
  const p = playerById(e.playerId);
  const v = readEntryValue();
  const ok = !!(g && p && Number.isFinite(v));
  const btn = $('#e-submit');
  const existing = g && p && hasResult(p, g.id) ? p.results[g.id].value : null;
  if (btn) {
    btn.disabled = !ok;
    btn.textContent = existing != null ? '🔁 Uppdatera resultat' : '🚀 Skicka in';
  }
  const hint = $('#e-hint');
  if (hint) {
    let h = '';
    if (!p && g) h = 'Välj vem som spelade.';
    if (g && !entryInputsEmpty() && !Number.isFinite(v)) {
      h = g.type === 'time' ? 'Skriv minuter och sekunder, till exempel 1 och 23,45.' : 'Det där ser inte ut som ett tal.';
    }
    if (existing != null && p) {
      h = `${esc(p.name)} har redan ${formatValue(g.type, existing)} här. Sparar du ersätts det. <button class="link danger" data-action="entry-delete">Ta bort resultatet</button>`;
    }
    hint.innerHTML = h;
  }
  return ok;
}

function focusEntryInput() {
  const g = gameById(app.entry.gameId);
  if (!g || g.type === 'placement') return;
  const input = g.type === 'points' ? $('#v-points') : $('#v-sec');
  if (!input) return;
  input.focus({ preventScroll: true });
  setTimeout(() => {
    const sec = $('#e-value-sec');
    if (sec) sec.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 280);
}

async function submitEntry(valueOverride) {
  if (app.sheetBusy || !app.entry) return;
  const e = app.entry;
  const g = gameById(e.gameId);
  const p = playerById(e.playerId);
  const value = valueOverride !== undefined ? valueOverride : readEntryValue();
  if (!g || !p || !Number.isFinite(value)) return;
  e.value = value;
  unlockAudio();
  buzz(15);
  if (document.activeElement) document.activeElement.blur();

  const beforeState = app.state;
  const afterState = {
    ...beforeState,
    players: beforeState.players.map((x) => (x.id === p.id
      ? { ...x, results: { ...x.results, [g.id]: { value, at: new Date().toISOString() } } }
      : x)),
  };
  const before = { d: app.derived, s: app.sim };
  const after = { d: computeStandings(afterState), s: simulate(afterState) };
  const entry = after.d.tables.get(g.id).entries.find((x) => x.player.id === p.id);

  app.sheetBusy = true;
  setSheetContent(calcHtml(p, g));
  const anim = runCalc(entry.rank, afterState.players.length);
  const save = app.store.saveResult(p.id, g.id, value, {
    by: app.meId || undefined,
    message: `${g.emoji} ${p.name}: ${formatValue(g.type, value)} i ${g.name}`,
  });
  try {
    await Promise.all([save, anim.minDone]);
  } catch (err) {
    anim.stop();
    app.sheetBusy = false;
    sound.error();
    buzz([60, 40, 60]);
    showEntryError(err);
    return;
  }
  await anim.land();
  app.sheetBusy = false;
  if (!app.sheetOpen) return;
  if (refreshState()) render();
  showReveal({ p, g, value, before, after, entry, playerCount: afterState.players.length });
  setTimeout(doPoll, 2000);
}

function calcHtml(p, g) {
  return `<div class="calc" data-action="calc-skip">
    <div class="calc-who">${avatar(p, 'md')}<span><b>${esc(p.name)}</b><small>${esc(g.emoji)} ${esc(g.name)}</small></span></div>
    <div class="calc-stage">
      <div class="calc-ring"></div>
      <div class="slot-num" id="slot-num">?</div>
    </div>
    <div class="calc-label">Placering i grenen</div>
    <div class="calc-msg" id="calc-msg">Skickar in till domarbordet...</div>
    <div class="calc-progress"><i></i></div>
  </div>`;
}

function runCalc(target, max) {
  let stopped = false;
  let landing = false;
  let skip = null;
  const minDone = new Promise((resolve) => {
    const t = setTimeout(resolve, 2600);
    skip = () => { clearTimeout(t); resolve(); };
  });
  app.calcSkip = skip;
  const msgs = [...CALC_MESSAGES].sort(() => Math.random() - 0.5);
  let mi = 0;
  const msgTimer = setInterval(() => {
    const el = $('#calc-msg');
    if (!el) return;
    el.classList.remove('fade');
    void el.offsetWidth;
    el.classList.add('fade');
    el.textContent = msgs[mi++ % msgs.length];
  }, 750);
  const top = Math.max(2, max);
  const spin = () => {
    if (stopped || landing) return;
    const el = $('#slot-num');
    if (el) el.textContent = String(1 + Math.floor(Math.random() * top));
    sound.tick();
    setTimeout(spin, 75);
  };
  spin();
  return {
    minDone,
    stop() { stopped = true; clearInterval(msgTimer); app.calcSkip = null; },
    async land() {
      landing = true;
      clearInterval(msgTimer);
      app.calcSkip = null;
      const msg = $('#calc-msg');
      if (msg) msg.textContent = 'Och placeringen blir...';
      const delays = [90, 120, 160, 210, 270, 340];
      for (const d of delays) {
        if (stopped) return;
        const el = $('#slot-num');
        let n = 1 + Math.floor(Math.random() * top);
        if (n === target && top > 1) n = (n % top) + 1;
        if (el) el.textContent = String(n);
        sound.tick();
        buzz(5);
        await sleep(d);
      }
      const el = $('#slot-num');
      if (el) { el.textContent = String(target); el.classList.add('land'); }
      sound.pop();
      buzz(30);
      await sleep(650);
    },
  };
}

function showEntryError(err) {
  setSheetContent(`${sheetHead('Hoppsan')}
    <div class="calc calc-error">
      <div class="big-emoji">🙈</div>
      <h2>Det gick inte att spara</h2>
      <p>${esc(err && err.message ? err.message : 'Okänt fel')}</p>
      <p class="muted small">Inget är förlorat. Försök igen när nätet är tillbaka.</p>
    </div>
    <div class="sheet-foot">
      <button class="btn btn-primary btn-block btn-xl" data-action="entry-retry">🔁 Försök igen</button>
      <button class="btn btn-block" data-action="entry-back">Tillbaka</button>
    </div>`);
}

function showReveal({ p, g, value, before, after, entry, playerCount }) {
  const t = after.d.tables.get(g.id);
  const rb = before.d.byId.get(p.id);
  const ra = after.d.byId.get(p.id);
  const ob = before.s.odds.get(p.id) || { win: 0 };
  const oa = after.s.odds.get(p.id) || { win: 0 };
  const hadBefore = rb && rb.played > 0;
  const totalDelta = hadBefore ? rb.rank - ra.rank : 0;
  const oddsDelta = Math.round(oa.win * 100) - Math.round(ob.win * 100);
  const wasLeader = hadBefore && rb.rank === 1;
  const tookLead = ra.rank === 1 && !wasLeader && after.d.entered > 1;
  const isLast = entry.rank === t.playedCount && t.playedCount >= 3 && entry.rank > 3;

  let headline;
  let medalIcon;
  if (entry.rank === 1) { headline = t.complete ? 'Grenvinnare!' : 'Leder grenen!'; medalIcon = '🥇'; }
  else if (entry.rank === 2) { headline = 'Silverläge!'; medalIcon = '🥈'; }
  else if (entry.rank === 3) { headline = 'Pallplats!'; medalIcon = '🥉'; }
  else if (isLast) { headline = 'Någon måste ju vara sist'; medalIcon = '🐢'; }
  else { headline = 'Snyggt kämpat!'; medalIcon = '💪'; }

  let quip;
  if (tookLead) quip = '👑 Ny ledare i HERE 5-kampen!';
  else if (wasLeader && ra.rank === 1) quip = '👑 Håller kvar ledningen!';
  else if (totalDelta > 0) quip = `🎢 Klättrar ${totalDelta} ${totalDelta === 1 ? 'placering' : 'placeringar'} i totalen!`;
  else if (totalDelta < 0) quip = `📉 Tappar ${-totalDelta} ${totalDelta === -1 ? 'placering' : 'placeringar'} i totalen`;
  else if (!hadBefore) quip = ra.rank <= 3 ? '🚀 Rakt in på pallen i totalen!' : '🎟️ Nu är du med i matchen!';
  else quip = 'Ställningen står still. På den nästa!';

  const totalDeltaHtml = totalDelta > 0 ? `<em class="up">▲${totalDelta}</em>` : totalDelta < 0 ? `<em class="down">▼${-totalDelta}</em>` : '';
  const oddsDeltaHtml = oddsDelta > 0 ? `<em class="up">+${oddsDelta}</em>` : oddsDelta < 0 ? `<em class="down">${oddsDelta}</em>` : '';

  setSheetContent(`${sheetHead('Resultat')}
    <div class="reveal">
      <div class="reveal-burst"></div>
      <div class="reveal-top">${avatar(p, 'lg')}<span><b>${esc(p.name)}</b><small>${esc(g.emoji)} ${esc(g.name)} · ${formatValue(g.type, value)}</small></span></div>
      <div class="reveal-rank"><span class="reveal-medal">${medalIcon}</span>${ordinal(entry.rank)}</div>
      <div class="reveal-title">${headline}</div>
      <span class="chip ${t.complete ? 'ok' : 'warn'}">${t.complete ? '✅ Slutplacering i grenen' : `⏳ Tillfällig placering · ${t.playedCount} av ${playerCount} har spelat`}</span>
      <div class="reveal-stats">
        <div class="stat"><small>Grenpoäng</small><b>+${entry.points}</b></div>
        <div class="stat"><small>Totalt</small><b>${ordinal(ra.rank)}</b>${totalDeltaHtml}</div>
        <div class="stat"><small>Vinstchans</small><b>${pct(oa.win)}</b>${oddsDeltaHtml}</div>
      </div>
      <p class="reveal-quip">${quip}</p>
    </div>
    <div class="sheet-foot">
      <button class="btn btn-primary btn-block btn-xl" data-action="entry-next">➕ Lägg in nästa</button>
      <button class="btn btn-block" data-action="entry-done">🏆 Se ställningen</button>
    </div>`);

  if (entry.rank === 1 || tookLead) {
    sound.fanfare();
    buzz([40, 60, 40, 60, 120]);
    confetti({ count: tookLead ? 220 : 150 });
    if (tookLead && entry.rank === 1) setTimeout(() => confetti({ count: 120 }), 700);
  } else if (isLast) {
    sound.sad();
    buzz([80, 80, 200]);
  } else {
    sound.success();
    buzz([30, 50, 30]);
    if (entry.rank <= 3 || totalDelta > 0) confetti({ count: 60 });
  }
}

function entryNext() {
  const prev = app.entry;
  app.entry = { gameId: prev ? prev.gameId : null, playerId: null, place: null, value: NaN, prefilled: false };
  setSheetContent(entryFormHtml());
  mountEntry(false);
  const sec = $('#e-players-sec');
  if (sec) sec.scrollIntoView({ block: 'start' });
}

function entryBack() {
  const e = app.entry;
  setSheetContent(entryFormHtml());
  renderEntryGames();
  renderEntryPlayers();
  renderEntryValue();
  const g = gameById(e.gameId);
  if (g && Number.isFinite(e.value)) setEntryInputs(g, e.value);
  e.prefilled = false;
  validateEntry();
}

async function deleteEntryResult() {
  const e = app.entry;
  const g = gameById(e.gameId);
  const p = playerById(e.playerId);
  if (!g || !p || !hasResult(p, g.id)) return;
  if (!confirm(`Ta bort ${p.name}s resultat i ${g.name}?`)) return;
  app.sheetBusy = true;
  try {
    await app.store.deleteResult(p.id, g.id, `🗑️ Ta bort ${p.name}s resultat i ${g.name}`);
    app.sheetBusy = false;
    refreshState();
    render();
    closeSheet();
    toast('Resultatet är borttaget');
  } catch (err) {
    app.sheetBusy = false;
    toast(err.message, 'error');
  }
}

// ----- Spelare-ark -----

function openPlayerSheet(id = null) {
  const p = id ? playerById(id) : null;
  const used = new Set(app.state.players.map((x) => x.emoji));
  const free = PLAYER_EMOJIS.filter((x) => !used.has(x));
  const usedColors = new Set(app.state.players.map((x) => x.color));
  const freeColors = COLORS.filter((c) => !usedColors.has(c));
  app.draft = {
    kind: 'player',
    id: p ? p.id : null,
    emoji: p ? p.emoji : pick(free.length ? free : PLAYER_EMOJIS),
    color: p ? p.color : pick(freeColors.length ? freeColors : COLORS),
  };
  const d = app.draft;
  openSheet(`${sheetHead(p ? 'Redigera spelare' : 'Ny spelare')}
    <div class="sheet-body">
      <div class="preview">
        <span class="av av-xl" id="pv-av" style="--c:${esc(d.color)}">${esc(d.emoji)}</span>
        <b id="pv-name">${p ? esc(p.name) : 'Ditt namn'}</b>
      </div>
      <label class="field"><span>Namn</span>
        <input id="p-name" type="text" maxlength="20" autocomplete="off" autocapitalize="words" enterkeyhint="done" placeholder="Till exempel Niklas" value="${p ? esc(p.name) : ''}">
      </label>
      <div class="field"><span>Välj figur</span>
        <div class="emoji-grid">${PLAYER_EMOJIS.map((em) => `<button class="emoji-btn ${em === d.emoji ? 'sel' : ''} ${used.has(em) && (!p || p.emoji !== em) ? 'used' : ''}" data-action="draft-emoji" data-v="${em}">${em}</button>`).join('')}</div>
      </div>
      <div class="field"><span>Färg</span>
        <div class="color-row">${COLORS.map((c) => `<button class="swatch ${c === d.color ? 'sel' : ''}" style="--c:${c}" data-action="draft-color" data-v="${c}" aria-label="Färg ${c}"></button>`).join('')}</div>
      </div>
      ${p ? '' : `<label class="check"><input type="checkbox" id="p-me" ${me() ? '' : 'checked'}><span>Det här är jag</span></label>`}
      ${p ? `<button class="btn btn-danger btn-block" data-action="player-delete" data-id="${esc(p.id)}">🗑️ Ta bort spelaren</button>` : ''}
    </div>
    <div class="sheet-foot"><button class="btn btn-primary btn-xl btn-block" id="draft-save" data-action="player-save">${p ? '💾 Spara' : '🎉 Skapa spelare'}</button></div>`);
}

async function savePlayerDraft() {
  const d = app.draft;
  const input = $('#p-name');
  const name = input.value.trim().replace(/\s+/g, ' ');
  if (!name) { shake(input.closest('.field')); toast('Skriv ett namn först'); input.focus(); return; }
  const dup = app.state.players.find((x) => x.id !== d.id && x.name.toLowerCase() === name.toLowerCase());
  if (dup) { shake(input.closest('.field')); toast('Det namnet är redan taget'); return; }
  const isNew = !d.id;
  const id = d.id || makeId(name, 'spelare');
  const btn = $('#draft-save');
  btn.disabled = true;
  btn.textContent = 'Sparar...';
  unlockAudio();
  app.sheetBusy = true;
  try {
    await app.store.savePlayer({ id, name, emoji: d.emoji, color: d.color },
      isNew ? `${d.emoji} Ny spelare: ${name}` : `${d.emoji} Uppdatera ${name}`);
    app.sheetBusy = false;
    if (isNew && $('#p-me') && $('#p-me').checked) setMe(id);
    refreshState();
    render();
    closeSheet();
    if (isNew) {
      toast(`Välkommen ${name}! 🎉`);
      sound.success();
      confetti({ count: 90 });
    } else {
      toast('Sparat ✅');
    }
  } catch (err) {
    app.sheetBusy = false;
    btn.disabled = false;
    btn.textContent = isNew ? '🎉 Skapa spelare' : '💾 Spara';
    toast(err.message, 'error');
  }
}

async function deletePlayer(id) {
  const p = playerById(id);
  if (!p) return;
  if (!confirm(`Ta bort ${p.name} och alla ${p.name}s resultat? Det går inte att ångra här i appen.`)) return;
  app.sheetBusy = true;
  try {
    await app.store.deletePlayer(id, `🗑️ Ta bort spelare ${p.name}`);
    app.sheetBusy = false;
    if (app.meId === id) setMe(null);
    refreshState();
    closeSheet({ nav: '#/spelare' });
    render();
    toast(`${p.name} är borttagen`);
  } catch (err) {
    app.sheetBusy = false;
    toast(err.message, 'error');
  }
}

// ----- Gren-ark -----

function openGameSheet(id = null) {
  const g = id ? gameById(id) : null;
  const locked = !!g && app.state.players.some((p) => hasResult(p, g.id));
  const used = new Set(app.state.games.map((x) => x.emoji));
  const free = GAME_EMOJIS.filter((x) => !used.has(x));
  app.draft = { kind: 'game', id: g ? g.id : null, emoji: g ? g.emoji : (free[0] || '🎯'), type: g ? g.type : 'points', locked };
  const d = app.draft;
  openSheet(`${sheetHead(g ? 'Redigera gren' : 'Ny gren')}
    <div class="sheet-body">
      <div class="preview"><span class="game-emoji xl" id="pv-av">${esc(d.emoji)}</span><b id="pv-name">${g ? esc(g.name) : 'Grenens namn'}</b></div>
      <label class="field"><span>Namn</span>
        <input id="g-name" type="text" maxlength="28" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" placeholder="Till exempel Pilkastning" value="${g ? esc(g.name) : ''}">
      </label>
      <div class="field"><span>Vad mäter vi?</span>
        <div class="type-grid">${Object.entries(TYPES).map(([k, t]) => `
          <button class="type-card ${k === d.type ? 'sel' : ''}" data-action="draft-type" data-v="${k}" ${locked && k !== d.type ? 'disabled' : ''}>
            <span class="type-icon">${t.icon}</span><b>${t.label}</b><small>${t.rule}</small>
          </button>`).join('')}</div>
        ${locked ? '<small class="muted">Typen går inte att byta när det finns resultat.</small>' : ''}
      </div>
      <div class="field"><span>Ikon</span>
        <div class="emoji-grid">${GAME_EMOJIS.map((em) => `<button class="emoji-btn ${em === d.emoji ? 'sel' : ''}" data-action="draft-emoji" data-v="${em}">${em}</button>`).join('')}</div>
      </div>
      ${g ? `<button class="btn btn-danger btn-block" data-action="game-delete" data-id="${esc(g.id)}">🗑️ Ta bort grenen</button>` : ''}
    </div>
    <div class="sheet-foot"><button class="btn btn-primary btn-xl btn-block" id="draft-save" data-action="game-save">${g ? '💾 Spara' : '✨ Skapa gren'}</button></div>`);
}

async function saveGameDraft() {
  const d = app.draft;
  const input = $('#g-name');
  const name = input.value.trim().replace(/\s+/g, ' ');
  if (!name) { shake(input.closest('.field')); toast('Ge grenen ett namn'); input.focus(); return; }
  const dup = app.state.games.find((x) => x.id !== d.id && x.name.toLowerCase() === name.toLowerCase());
  if (dup) { shake(input.closest('.field')); toast('Det finns redan en gren med det namnet'); return; }
  const isNew = !d.id;
  const id = d.id || makeId(name, 'gren');
  const btn = $('#draft-save');
  btn.disabled = true;
  btn.textContent = 'Sparar...';
  app.sheetBusy = true;
  try {
    await app.store.saveGame({ id, name, emoji: d.emoji, type: d.type },
      isNew ? `${d.emoji} Ny gren: ${name}` : `${d.emoji} Uppdatera gren ${name}`);
    app.sheetBusy = false;
    refreshState();
    closeSheet({ nav: isNew ? `#/gren/${encodeURIComponent(id)}` : null });
    render();
    toast(isNew ? `${d.emoji} ${name} är skapad!` : 'Sparat ✅');
  } catch (err) {
    app.sheetBusy = false;
    btn.disabled = false;
    btn.textContent = isNew ? '✨ Skapa gren' : '💾 Spara';
    toast(err.message, 'error');
  }
}

async function deleteGame(id) {
  const g = gameById(id);
  if (!g) return;
  if (!confirm(`Ta bort grenen ${g.name}? Resultaten i den räknas inte längre.`)) return;
  app.sheetBusy = true;
  try {
    await app.store.deleteGame(id, `🗑️ Ta bort gren ${g.name}`);
    app.sheetBusy = false;
    refreshState();
    closeSheet({ nav: '#/grenar' });
    render();
    toast(`${g.name} är borttagen`);
  } catch (err) {
    app.sheetBusy = false;
    toast(err.message, 'error');
  }
}

// ----- Vem är du -----

function openPickMe() {
  if (!app.state.players.length) { openPlayerSheet(); return; }
  openSheet(`${sheetHead('Vem är du?')}
    <div class="sheet-body">
      <p class="muted">Välj din spelare så visar startsidan din placering och vinstchans.</p>
      <div class="pick-grid pick-players">${app.state.players.map((p) => `
        <button class="pick pick-p ${p.id === app.meId ? 'sel' : ''}" data-action="set-me" data-id="${esc(p.id)}">${avatar(p, 'md')}<b>${esc(p.name)}</b></button>`).join('')}</div>
    </div>
    <div class="sheet-foot"><button class="btn btn-primary btn-block" data-action="new-player">＋ Jag är ny, skapa spelare</button></div>`);
}

// ---------- Övrigt ----------

async function changePlanned(delta) {
  const cur = totalEvents();
  const next = Math.min(20, Math.max(Math.max(1, app.state.games.length), cur + delta));
  if (next === cur) return;
  try {
    await app.store.setPlannedEvents(next, `Antal grenar: ${next}`);
    refreshState();
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function shareLink() {
  const url = `${location.origin}${location.pathname}#k=${encodeURIComponent(app.store.token)}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'HERE 5-kamp', text: 'Häng med i HERE 5-kampen! Öppna länken så kommer du in direkt.', url });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Länken är kopierad 📋');
  } catch {
    window.prompt('Kopiera länken:', url);
  }
}

function demoSeed() {
  const now = Date.now();
  const at = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const games = [
    { id: 'pilkastning-demo', name: 'Pilkastning', emoji: '🎯', type: 'points' },
    { id: 'ankfiske-demo', name: 'Ankfiske', emoji: '🦆', type: 'points' },
    { id: 'springlopp-demo', name: 'Springa runt dammen', emoji: '🏃', type: 'time' },
    { id: 'radiobil-demo', name: 'Radiobilar', emoji: '🏎️', type: 'placement' },
  ];
  const people = [
    ['Niklas', '😎', '#ff4fa3', { 'pilkastning-demo': 42, 'ankfiske-demo': 7, 'springlopp-demo': 62.4, 'radiobil-demo': 2 }],
    ['Anna', '🦄', '#a78bff', { 'pilkastning-demo': 37, 'ankfiske-demo': 9, 'springlopp-demo': 58.9, 'radiobil-demo': 1 }],
    ['Jonas', '🐸', '#b6ff3b', { 'pilkastning-demo': 51, 'ankfiske-demo': 5 }],
    ['Sara', '🦊', '#ff8a3d', { 'pilkastning-demo': 28, 'ankfiske-demo': 9, 'springlopp-demo': 71.25 }],
    ['Erik', '🤖', '#3be8ff', { 'pilkastning-demo': 45 }],
    ['Maja', '🐼', '#ffd84d', { 'pilkastning-demo': 33 }],
  ];
  const files = new Map();
  files.set('games.json', { plannedEvents: 5, games: games.map((g, i) => ({ ...g, createdAt: at(200 - i) })) });
  people.forEach(([name, emoji, color, res], i) => {
    const id = `${name.toLowerCase()}-demo`;
    const results = {};
    Object.entries(res).forEach(([gid, value], j) => { results[gid] = { value, at: at(150 - j * 30 - i * 4) }; });
    files.set(`players/${id}.json`, { id, name, emoji, color, createdAt: at(300 - i), results });
  });
  app.store.write(files);
}

// ---------- Välkomstskärm ----------

function renderWelcome(error = '') {
  clearTimeout(app.pollTimer);
  document.body.classList.add('welcome-mode');
  $('#top').innerHTML = '';
  $('#nav').innerHTML = '';
  $('#view').innerHTML = `<div class="welcome">
    <div class="floaters"><span>🎯</span><span>🎢</span><span>🏆</span><span>🎡</span><span>⏱️</span></div>
    <div class="welcome-logo"><span class="brand-here">HERE</span><span class="brand-5">5-kamp</span></div>
    <p class="lead">Poängjakten på Liseberg. Skapa din spelare, lägg in resultaten och se vem som tar hem det.</p>
    <div class="card welcome-card">
      <h3>Har du fått en länk?</h3>
      <p class="muted">Öppna inbjudningslänken så kommer du in direkt. Annars kan du klistra in nyckeln här.</p>
      <input id="w-key" type="text" placeholder="github_pat_..." autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      <button class="btn btn-primary btn-block" data-action="welcome-connect">Anslut</button>
      <p class="err" id="w-err">${esc(error)}</p>
    </div>
    <button class="btn btn-ghost" data-action="welcome-demo">Prova demoläget</button>
  </div>`;
}

async function connectWithKey() {
  const input = $('#w-key');
  const token = (input.value || '').trim().replace(/^.*[#&]k=/, '');
  const err = $('#w-err');
  if (!token) { err.textContent = 'Klistra in nyckeln först.'; shake(input); return; }
  const btn = $('[data-action="welcome-connect"]');
  btn.disabled = true;
  btn.textContent = 'Ansluter...';
  const store = new GitHubStore({ ...DATA_REPO, token: decodeURIComponent(token) });
  try {
    await store.poll();
    localStorage.setItem('fk_token', store.token);
    localStorage.setItem('fk_mode', 'github');
    startApp(store, true);
    toast('Ansluten! 🎉');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Anslut';
    err.textContent = e.kind === 'notfound' ? 'Nyckeln kommer inte åt 5-kamp-repot.' : e.message;
  }
}

// ---------- Händelser ----------

const actions = {
  'open-entry': (el) => openEntry({ gameId: el.dataset.game || null, playerId: el.dataset.player || null }),
  'close-sheet': () => { if (!app.sheetBusy) closeSheet(); },
  'entry-game': (el) => {
    const e = app.entry;
    if (e.gameId === el.dataset.id) return;
    e.gameId = el.dataset.id;
    e.prefilled = false;
    buzz(8);
    renderEntryGames();
    renderEntryPlayers();
    renderEntryValue();
    prefillEntry(true);
    validateEntry();
    if (e.playerId) focusEntryInput();
    else { const s = $('#e-players-sec'); if (s) s.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  },
  'entry-player': (el) => {
    const e = app.entry;
    e.playerId = el.dataset.id;
    buzz(8);
    for (const b of $$('[data-action="entry-player"]')) b.classList.toggle('sel', b.dataset.id === e.playerId);
    prefillEntry();
    validateEntry();
    if (e.gameId) focusEntryInput();
  },
  'entry-place': (el) => {
    app.entry.place = Number(el.dataset.n);
    app.entry.prefilled = false;
    buzz(8);
    for (const b of $$('[data-action="entry-place"]')) b.classList.toggle('sel', b === el);
    validateEntry();
  },
  'entry-submit': () => submitEntry(),
  'entry-retry': () => submitEntry(app.entry ? app.entry.value : undefined),
  'entry-back': () => entryBack(),
  'entry-next': () => entryNext(),
  'entry-done': () => closeSheet({ nav: '#/' }),
  'entry-delete': () => deleteEntryResult(),
  'calc-skip': () => { if (app.calcSkip) app.calcSkip(); },
  'new-player': () => openPlayerSheet(),
  'edit-player': (el) => openPlayerSheet(el.dataset.id),
  'player-save': () => savePlayerDraft(),
  'player-delete': (el) => deletePlayer(el.dataset.id),
  'new-game': () => openGameSheet(),
  'edit-game': (el) => openGameSheet(el.dataset.id),
  'game-save': () => saveGameDraft(),
  'game-delete': (el) => deleteGame(el.dataset.id),
  'draft-emoji': (el) => {
    app.draft.emoji = el.dataset.v;
    for (const b of $$('[data-action="draft-emoji"]')) b.classList.toggle('sel', b === el);
    const pv = $('#pv-av');
    if (pv) { pv.textContent = el.dataset.v; shake(pv); }
    buzz(8);
  },
  'draft-color': (el) => {
    app.draft.color = el.dataset.v;
    for (const b of $$('[data-action="draft-color"]')) b.classList.toggle('sel', b === el);
    const pv = $('#pv-av');
    if (pv) pv.style.setProperty('--c', el.dataset.v);
    buzz(8);
  },
  'draft-type': (el) => {
    if (app.draft.locked) return;
    app.draft.type = el.dataset.v;
    for (const b of $$('[data-action="draft-type"]')) b.classList.toggle('sel', b === el);
    buzz(8);
  },
  'pick-me': () => openPickMe(),
  'set-me': (el) => {
    const p = playerById(el.dataset.id);
    if (!p) return;
    setMe(p.id);
    if (app.sheetOpen) closeSheet();
    render();
    toast(`Hej ${p.name}! 👋`);
  },
  planned: (el) => changePlanned(Number(el.dataset.d)),
  sync: () => { app.pollDelay = POLL_MS; doPoll(); },
  'share-link': () => shareLink(),
  logout: () => {
    const isGh = app.store.kind === 'github';
    if (!confirm(isGh ? 'Koppla från den här enheten? Du behöver länken igen för att komma tillbaka.' : 'Lämna demoläget?')) return;
    localStorage.removeItem('fk_token');
    localStorage.removeItem('fk_mode');
    localStorage.removeItem('fk_ranks');
    app.store = null;
    app.sig = null;
    location.hash = '#/';
    renderWelcome();
  },
  'demo-seed': () => {
    if (app.state.players.length && !confirm('Ersätt demodatan med exempeldata?')) return;
    demoSeed();
    refreshState();
    render();
    toast('Exempeldata inlagd 🎲');
  },
  'demo-clear': () => {
    if (!confirm('Tömma all demodata?')) return;
    app.store.clear();
    refreshState();
    render();
  },
  'welcome-connect': () => connectWithKey(),
  'welcome-demo': () => {
    localStorage.setItem('fk_mode', 'demo');
    startApp(new LocalStore(), true);
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  ev.preventDefault();
  fn(el, ev);
});

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'v-points' || t.id === 'v-min' || t.id === 'v-sec') {
    if (app.entry) app.entry.prefilled = false;
    validateEntry();
  } else if (t.id === 'p-name' || t.id === 'g-name') {
    const pv = $('#pv-name');
    if (pv) pv.textContent = t.value.trim() || (t.id === 'p-name' ? 'Ditt namn' : 'Grenens namn');
  }
});

document.addEventListener('change', (ev) => {
  if (ev.target.id === 'sound-toggle') {
    setSound(ev.target.checked);
    if (ev.target.checked) { unlockAudio(); sound.success(); }
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && app.sheetOpen && !app.sheetBusy) { closeSheet(); return; }
  if (ev.key !== 'Enter') return;
  const t = ev.target;
  if (t.id === 'v-min') { ev.preventDefault(); const s = $('#v-sec'); if (s) s.focus(); return; }
  if (t.id === 'v-points' || t.id === 'v-sec') {
    ev.preventDefault();
    if (validateEntry()) submitEntry();
    else t.blur();
    return;
  }
  if (t.id === 'p-name' || t.id === 'g-name') { ev.preventDefault(); t.blur(); return; }
  if (t.id === 'w-key') { ev.preventDefault(); connectWithKey(); }
});

document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (app.viewDirty && app.store) render();
  }, 50);
});

window.addEventListener('hashchange', () => {
  window.scrollTo(0, 0);
  if (app.store && !document.body.classList.contains('welcome-mode')) render();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { app.pollDelay = POLL_MS; doPoll(); }
  else clearTimeout(app.pollTimer);
});

window.addEventListener('online', () => { app.pollDelay = POLL_MS; doPoll(); });

window.addEventListener('storage', (ev) => {
  if (app.store && app.store.kind === 'local' && ev.key === 'fk_demo_files') {
    if (refreshState()) render();
  }
});

// Håll arken ovanför tangentbordet på mobilen.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const fit = () => {
    document.documentElement.style.setProperty('--vvh', `${vv.height}px`);
    document.documentElement.style.setProperty('--vvt', `${vv.offsetTop}px`);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
}

// ---------- Start ----------

function readKeyFromUrl() {
  const all = `${location.search}&${location.hash}`;
  const m = all.match(/[?#&]k(?:ey)?=([^&#]+)/);
  if (!m) return;
  localStorage.setItem('fk_token', decodeURIComponent(m[1]));
  localStorage.setItem('fk_mode', 'github');
  history.replaceState(null, '', `${location.pathname}#/`);
}

function startApp(store, fresh = false) {
  app.store = store;
  app.sig = null;
  app.loaded = store.kind === 'local' || store.hasCache();
  app.sync = { status: 'idle', error: null, lastOk: fresh && store.kind === 'github' ? Date.now() : 0 };
  if (app.loaded) refreshState();
  if (fresh && store.kind === 'github') { app.loaded = true; refreshState(); }
  render();
  if (store.kind === 'github') {
    if (fresh) schedulePoll(POLL_MS);
    else doPoll();
  }
}

function boot() {
  readKeyFromUrl();
  const mode = localStorage.getItem('fk_mode');
  const token = localStorage.getItem('fk_token');
  if (mode === 'demo') return startApp(new LocalStore());
  if (token) return startApp(new GitHubStore({ ...DATA_REPO, token }));
  renderWelcome();
}

boot();
