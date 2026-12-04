// Datalager. GitHubStore läser och skriver JSON-filer i repots data-branch,
// LocalStore är demoläget som bara sparar i webbläsaren.
// Filstruktur i båda: games.json och players/<id>.json

const API = 'https://api.github.com';
const OVERRIDE_MS = 25000;

export class StoreError extends Error {
  constructor(message, { status = 0, kind = 'unknown' } = {}) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function encodeB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function decodeB64(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const isDataPath = (p) => p === 'games.json' || /^players\/[^/]+\.json$/.test(p);
const emptyGames = () => ({ plannedEvents: 5, games: [] });

// Gemensam logik för båda lagren: bygger state och gör ändringar som
// idempotenta mutationer, så att en omkörning efter konflikt blir rätt.
class BaseStore {
  getState() {
    const files = this.currentFiles();
    const gamesFile = files.get('games.json') || emptyGames();
    const players = [];
    for (const [path, data] of files) {
      if (path.startsWith('players/') && data && data.id) {
        players.push({ ...data, results: data.results || {} });
      }
    }
    players.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.name.localeCompare(b.name, 'sv'));
    return {
      plannedEvents: Math.max(1, Number(gamesFile.plannedEvents) || 5),
      games: Array.isArray(gamesFile.games) ? gamesFile.games : [],
      players,
    };
  }

  playerPath(id) {
    return `players/${id}.json`;
  }

  async saveResult(playerId, gameId, value, meta = {}) {
    const msg = meta.message || `Resultat för ${playerId} i ${gameId}`;
    return this.mutate(this.playerPath(playerId), (cur) => {
      if (!cur) throw new StoreError('Spelaren finns inte längre.', { kind: 'gone' });
      cur.results = cur.results || {};
      cur.results[gameId] = { value, at: new Date().toISOString(), ...(meta.by ? { by: meta.by } : {}) };
      return cur;
    }, msg);
  }

  async deleteResult(playerId, gameId, message) {
    return this.mutate(this.playerPath(playerId), (cur) => {
      if (!cur || !cur.results || !(gameId in cur.results)) return undefined;
      delete cur.results[gameId];
      return cur;
    }, message || `Ta bort resultat för ${playerId}`);
  }

  async savePlayer(player, message) {
    return this.mutate(this.playerPath(player.id), (cur) => {
      const base = cur || { id: player.id, createdAt: new Date().toISOString(), results: {} };
      return { ...base, name: player.name, emoji: player.emoji, color: player.color, id: player.id };
    }, message || `Spelare: ${player.name}`);
  }

  async deletePlayer(id, message) {
    return this.mutate(this.playerPath(id), () => null, message || `Ta bort spelare ${id}`);
  }

  async saveGame(game, message) {
    return this.mutate('games.json', (cur) => {
      const data = cur || emptyGames();
      data.games = Array.isArray(data.games) ? data.games : [];
      const i = data.games.findIndex((g) => g.id === game.id);
      if (i >= 0) data.games[i] = { ...data.games[i], ...game };
      else data.games.push({ createdAt: new Date().toISOString(), ...game });
      return data;
    }, message || `Gren: ${game.name}`);
  }

  async deleteGame(id, message) {
    return this.mutate('games.json', (cur) => {
      if (!cur || !cur.games || !cur.games.some((g) => g.id === id)) return undefined;
      cur.games = cur.games.filter((g) => g.id !== id);
      return cur;
    }, message || `Ta bort gren ${id}`);
  }

  async setPlannedEvents(n, message) {
    return this.mutate('games.json', (cur) => {
      const data = cur || emptyGames();
      if (data.plannedEvents === n) return undefined;
      data.plannedEvents = n;
      return data;
    }, message || `Antal grenar: ${n}`);
  }
}

export class GitHubStore extends BaseStore {
  constructor({ owner, repo, branch = 'data', token }) {
    super();
    this.kind = 'github';
    this.owner = owner;
    this.repo = repo;
    this.branch = branch;
    this.token = token;
    this.refSha = null;
    this.refEtag = null;
    this.blobs = new Map(); // blob-sha -> parsad JSON
    this.files = new Map(); // path -> { sha, data }
    this.overrides = new Map(); // path -> { sha, data, at } efter egna skrivningar
    this.queue = Promise.resolve();
    this.cacheKey = `fk_cache_${owner}_${repo}_${branch}`;
    this.restoreCache();
  }

  get repoPath() {
    return `/repos/${this.owner}/${this.repo}`;
  }

  get webUrl() {
    return `https://github.com/${this.owner}/${this.repo}/tree/${this.branch}`;
  }

  // Kör operationer en i taget så att läsning och skrivning inte krockar lokalt.
  serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async request(method, path, { body, etag } = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
    };
    if (body) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-None-Match'] = etag;
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch (e) {
      throw new StoreError('Ingen kontakt med GitHub. Kolla uppkopplingen.', { kind: 'network' });
    }
    if (res.status === 304) return { status: 304, etag };
    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = { message: text }; }
    }
    if (res.ok) return { status: res.status, data, etag: res.headers.get('ETag') };

    const msg = (data && data.message) || res.statusText;
    if (res.status === 401) throw new StoreError('Nyckeln fungerar inte. Den kan vara fel eller ha gått ut.', { status: 401, kind: 'auth' });
    if (res.status === 403 || res.status === 429) {
      if (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg)) {
        throw new StoreError('GitHub tycker att vi frågar för ofta. Vänta en minut.', { status: res.status, kind: 'rate' });
      }
      throw new StoreError('Nyckeln saknar skrivrätt till repot.', { status: res.status, kind: 'auth' });
    }
    if (res.status === 404) throw new StoreError('Hittade inte data på GitHub.', { status: 404, kind: 'notfound' });
    if (res.status === 409) throw new StoreError('Någon annan sparade samtidigt.', { status: 409, kind: 'conflict' });
    if (res.status === 422) throw new StoreError(`GitHub sa nej: ${msg}`, { status: 422, kind: 'invalid' });
    throw new StoreError(`GitHub-fel ${res.status}: ${msg}`, { status: res.status, kind: 'server' });
  }

  restoreCache() {
    try {
      const raw = localStorage.getItem(this.cacheKey);
      if (!raw) return;
      const c = JSON.parse(raw);
      this.refSha = c.refSha || null;
      this.refEtag = c.refEtag || null;
      this.files = new Map(c.files || []);
      for (const [, f] of this.files) if (f.sha) this.blobs.set(f.sha, f.data);
    } catch { /* trasig cache ignoreras */ }
  }

  saveCache() {
    try {
      localStorage.setItem(this.cacheKey, JSON.stringify({
        refSha: this.refSha,
        refEtag: this.refEtag,
        files: [...this.files],
      }));
    } catch { /* fullt lagringsutrymme spelar ingen roll */ }
  }

  hasCache() {
    return !!this.refSha;
  }

  currentFiles() {
    const out = new Map();
    for (const [p, f] of this.files) out.set(p, f.data);
    const now = Date.now();
    for (const [p, o] of this.overrides) {
      if (now - o.at > OVERRIDE_MS) { this.overrides.delete(p); continue; }
      if (o.data === null) out.delete(p);
      else out.set(p, o.data);
    }
    return out;
  }

  // Frågar GitHub om data-branchen har ändrats. En 304 kostar ingen kvot.
  poll() {
    return this.serial(() => this._poll());
  }

  async _poll() {
    const r = await this.request('GET', `${this.repoPath}/git/ref/heads/${this.branch}`, { etag: this.refSha ? this.refEtag : null });
    if (r.status === 304) return this.expireOverrides();
    const sha = r.data && r.data.object && r.data.object.sha;
    this.refEtag = r.etag;
    if (!sha) throw new StoreError('Konstigt svar från GitHub.', { kind: 'server' });
    if (sha === this.refSha) { this.saveCache(); return this.expireOverrides(); }
    await this.loadCommit(sha);
    return true;
  }

  expireOverrides() {
    let changed = false;
    const now = Date.now();
    for (const [p, o] of this.overrides) {
      if (now - o.at > OVERRIDE_MS) { this.overrides.delete(p); changed = true; }
    }
    return changed;
  }

  async loadCommit(sha) {
    const t = await this.request('GET', `${this.repoPath}/git/trees/${sha}?recursive=1`);
    const entries = (t.data.tree || []).filter((e) => e.type === 'blob' && isDataPath(e.path));
    const missing = entries.filter((e) => !this.blobs.has(e.sha));
    await Promise.all(missing.map(async (e) => {
      const b = await this.request('GET', `${this.repoPath}/git/blobs/${e.sha}`);
      try {
        this.blobs.set(e.sha, JSON.parse(decodeB64(b.data.content)));
      } catch {
        this.blobs.set(e.sha, null);
        console.warn('Kunde inte läsa', e.path);
      }
    }));
    const files = new Map();
    for (const e of entries) {
      const data = this.blobs.get(e.sha);
      if (data) files.set(e.path, { sha: e.sha, data });
      // Om trädet redan innehåller vår egen skrivning behövs inte överstyrningen längre.
      const o = this.overrides.get(e.path);
      if (o && o.sha === e.sha) this.overrides.delete(e.path);
    }
    for (const [p, o] of this.overrides) {
      if (o.data === null && !files.has(p)) this.overrides.delete(p);
    }
    this.files = files;
    this.refSha = sha;
    this.saveCache();
  }

  async getFresh(path) {
    try {
      const r = await this.request('GET', `${this.repoPath}/contents/${path}?ref=${this.branch}&t=${Date.now()}`);
      return { sha: r.data.sha, data: JSON.parse(decodeB64(r.data.content)) };
    } catch (e) {
      if (e.kind === 'notfound') return null;
      throw e;
    }
  }

  // Läser färsk fil, låter fn ändra den och sparar. Vid krock görs allt om.
  mutate(path, fn, message) {
    return this.serial(async () => {
      let lastErr;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const cur = await this.getFresh(path);
          const next = fn(cur ? structuredClone(cur.data) : null);
          if (next === undefined) return cur ? cur.data : null;
          if (next === null) {
            if (!cur) return null;
            await this.request('DELETE', `${this.repoPath}/contents/${path}`, {
              body: { message, sha: cur.sha, branch: this.branch },
            });
            this.overrides.set(path, { sha: null, data: null, at: Date.now() });
          } else {
            const r = await this.request('PUT', `${this.repoPath}/contents/${path}`, {
              body: {
                message,
                content: encodeB64(JSON.stringify(next, null, 2) + '\n'),
                branch: this.branch,
                ...(cur ? { sha: cur.sha } : {}),
              },
            });
            const blobSha = r.data && r.data.content && r.data.content.sha;
            if (blobSha) this.blobs.set(blobSha, next);
            this.overrides.set(path, { sha: blobSha, data: next, at: Date.now() });
          }
          return next;
        } catch (e) {
          lastErr = e;
          const retry = e.kind === 'conflict' || e.kind === 'invalid' || e.kind === 'network' || e.kind === 'server';
          if (!retry || attempt === 5) throw e;
          await sleep(250 + Math.random() * 600 * (attempt + 1));
        }
      }
      throw lastErr;
    });
  }

  async checkAccess() {
    const r = await this.request('GET', `${this.repoPath}`);
    const perms = r.data && r.data.permissions;
    if (perms && perms.push === false) {
      throw new StoreError('Nyckeln kan läsa men inte skriva. Den behöver Contents: Read and write.', { kind: 'auth' });
    }
    return r.data;
  }
}

export class LocalStore extends BaseStore {
  constructor() {
    super();
    this.kind = 'local';
    this.key = 'fk_demo_files';
    this.webUrl = null;
  }

  read() {
    try {
      return new Map(JSON.parse(localStorage.getItem(this.key) || '[]'));
    } catch {
      return new Map();
    }
  }

  write(map) {
    localStorage.setItem(this.key, JSON.stringify([...map]));
  }

  currentFiles() {
    return this.read();
  }

  hasCache() {
    return true;
  }

  async poll() {
    return false;
  }

  async mutate(path, fn) {
    await sleep(350);
    const files = this.read();
    const cur = files.has(path) ? structuredClone(files.get(path)) : null;
    const next = fn(cur);
    if (next === undefined) return cur;
    if (next === null) files.delete(path);
    else files.set(path, next);
    this.write(files);
    return next;
  }

  clear() {
    localStorage.removeItem(this.key);
  }
}
