// BTF local server — serves the dashboard and relays its data requests.
// Started (and restarted after updates) by server/server.js; run that, not this file.
//
//   node server/server.js            start the server (http://127.0.0.1:8787)
//   node server/server.js --check    test every data source once and exit
//
// No dependencies: Node 22+ built-ins only. API keys and data never leave this machine:
// the relay only forwards requests to the allowlisted data providers below, and API keys are
// read from .env and added here — the browser only ever sees the placeholder "FROM_ENV".

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createEngine } from './engine.js';
import { openHistory, toCsv } from './history.js';
import { createBreadth } from './breadth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');

// ---- config (.env in the repo root, optional) ----
const ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(ENV_FILE)) {
  try { process.loadEnvFile(ENV_FILE); } catch (e) { console.error('[env] could not read .env:', e.message); }
}
const env = k => (process.env[k] || '').trim();
const PORT = parseInt(env('PORT') || '8787', 10);
const HOST = env('HOST') || '127.0.0.1';          // localhost only; Tailscale serve proxies to this later
const VERSION = '1.4.0';
const GROQ_MODEL = env('GROQ_MODEL') || 'llama-3.3-70b-versatile';

// ---- relay allowlist: the data providers index.html talks to ----
const RELAY_HOSTS = new Set([
  'query1.finance.yahoo.com', 'query2.finance.yahoo.com',   // prices, volume, VIX, history
  'cdn.cboe.com',                                            // official VIX / VIX3M / SKEW history
  'api.stlouisfed.org', 'fred.stlouisfed.org',               // FRED macro + credit
  'production.dataviz.cnn.io',                               // CNN Fear & Greed
  'api.alternative.me', 'api.coingecko.com',                 // crypto Fear & Greed, BTC
  'www.aaii.com', 'www.naaim.org',                           // AAII survey, NAAIM exposure
  'gamma-api.polymarket.com', 'api.stocktwits.com',          // prediction markets, retail sentiment
  'www.alphavantage.co', 'finnhub.io', 'api.twelvedata.com', // optional keyed APIs
  'api.marketaux.com', 'newsapi.org',
  'www.reddit.com', 'reddit.com', 'feeds.reuters.com', 'news.google.com',
]);
// Dev/testing only: extra host:port entries (plain http allowed for these), e.g. "127.0.0.1:9911"
const EXTRA_HOSTS = new Set(env('RELAY_EXTRA_HOSTS').split(',').map(s => s.trim()).filter(Boolean));

// ---- API keys: the page sends "FROM_ENV"; the relay swaps in the key from .env ----
const SENTINEL = 'FROM_ENV';
const KEYED = {
  'www.alphavantage.co': { param: 'apikey',    env: 'ALPHA_VANTAGE_KEY', id: 'alphavantage' },
  'api.stlouisfed.org':  { param: 'api_key',   env: 'FRED_API_KEY',      id: 'fred' },
  'finnhub.io':          { param: 'token',     env: 'FINNHUB_KEY',       id: 'finnhub' },
  'api.twelvedata.com':  { param: 'apikey',    env: 'TWELVE_DATA_KEY',   id: 'twelvedata' },
  'api.marketaux.com':   { param: 'api_token', env: 'MARKETAUX_KEY',     id: 'marketaux' },
  'newsapi.org':         { param: 'apiKey',    env: 'NEWSAPI_KEY',       id: 'newsapi' },
};
// Which keys the page may use via FROM_ENV. FRED always works (keyless CSV fallback below).
function keyStatus() {
  const k = {};
  for (const v of Object.values(KEYED)) k[v.id] = !!env(v.env);
  k.fred = true;
  k.groq = !!env('GROQ_API_KEY');
  return k;
}

// ---- per-source freshness: how long a good response is reused before asking the provider again ----
const MIN = 60 * 1000, HOUR = 60 * MIN;
const TTL = {
  'query1.finance.yahoo.com': 60e3, 'query2.finance.yahoo.com': 60e3, 'api.coingecko.com': 60e3, 'finnhub.io': 60e3,
  'gamma-api.polymarket.com': 5 * MIN, 'api.stocktwits.com': 5 * MIN, 'production.dataviz.cnn.io': 10 * MIN,
  'www.reddit.com': 15 * MIN, 'reddit.com': 15 * MIN, 'feeds.reuters.com': 15 * MIN, 'news.google.com': 15 * MIN,
  'api.alternative.me': 30 * MIN, 'api.twelvedata.com': 30 * MIN, 'api.marketaux.com': 30 * MIN, 'newsapi.org': 30 * MIN,
  'cdn.cboe.com': 6 * HOUR, 'fred.stlouisfed.org': 6 * HOUR, 'api.stlouisfed.org': 6 * HOUR,
  'www.aaii.com': 6 * HOUR, 'www.naaim.org': 6 * HOUR,
  'www.alphavantage.co': 6 * HOUR,           // free tier ≈ 25 calls/day
};
const TTL_SCALE = parseFloat(env('RELAY_TTL_SCALE') || '1') || 1;   // dev/testing only
const ttlFor = host => (TTL[host] ?? 30e3) * TTL_SCALE;
const STALE_MAX = 7 * 24 * HOUR;            // serve a last-good copy up to a week old when a source is down

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const RELAY_TIMEOUT_MS = 15000;
const RELAY_MAX_BYTES = 15 * 1024 * 1024;

// ---- logging: never write query strings (they carry API keys) ----
fs.mkdirSync(CACHE_DIR, { recursive: true });
const LOG_FILE = path.join(DATA_DIR, 'server.log');
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}`;
  console.log(line);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
}
const safeUrl = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return '(bad url)'; } };
const redact = (s) => { let out = String(s); for (const v of Object.values(KEYED)) { const k = env(v.env); if (k) out = out.split(k).join('***'); } const g = env('GROQ_API_KEY'); if (g) out = out.split(g).join('***'); return out; };

// ---- source health (for the dashboard's Data Sources panel) ----
const health = new Map();   // host -> {okAt, errAt, status, error, staleServed, calls}
function note(host, ok, status, error) {
  const h = health.get(host) || { okAt: null, errAt: null, status: null, error: null, staleServed: 0, calls: 0 };
  h.calls++; h.status = status;
  if (ok) { h.okAt = Date.now(); h.error = null; } else { h.errAt = Date.now(); h.error = error || `HTTP ${status}`; }
  health.set(host, h);
}

function relayAllowed(target) {
  let u;
  try { u = new URL(target); } catch { return null; }
  if (EXTRA_HOSTS.has(u.host) && (u.protocol === 'http:' || u.protocol === 'https:')) return u;
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  return RELAY_HOSTS.has(u.hostname) ? u : null;
}

// ---- cache: memory + disk (last good response per request, keyed without real API keys) ----
const mem = new Map();      // cacheKey -> {ts, status, type, body}
const inflight = new Map();
const diskPath = key => path.join(CACHE_DIR, crypto.createHash('sha1').update(key).digest('hex') + '.json');
function cacheGet(key) {
  if (mem.has(key)) return mem.get(key);
  try {
    const j = JSON.parse(fs.readFileSync(diskPath(key), 'utf8'));
    const e = { ts: j.ts, status: j.status, type: j.type, body: Buffer.from(j.body, 'base64') };
    mem.set(key, e); return e;
  } catch { return null; }
}
function cachePut(key, e) {
  mem.set(key, e);
  if (mem.size > 800) { const old = Date.now() - STALE_MAX; for (const [k, v] of mem) if (v.ts < old) mem.delete(k); }
  try { fs.writeFileSync(diskPath(key), JSON.stringify({ ts: e.ts, status: e.status, type: e.type, body: e.body.toString('base64') })); } catch {}
}

async function fetchUpstream(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RELAY_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': UA, 'Accept': 'application/json,text/csv,text/html;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' } });
    const body = Buffer.from(await r.arrayBuffer());
    if (body.length > RELAY_MAX_BYTES) throw new Error('response too large');
    return { status: r.status, type: r.headers.get('content-type') || 'application/octet-stream', body };
  } finally { clearTimeout(timer); }
}

// Fresh cache hit → serve. Otherwise fetch; on failure fall back to the last good copy (marked stale).
// cacheKey never contains a real API key (it's built from the FROM_ENV request URL).
async function relayGet(cacheKey, fetchUrl, host, transform) {
  const hit = cacheGet(cacheKey);
  if (hit && Date.now() - hit.ts < ttlFor(host)) return { ...hit, cache: 'hit' };
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);
  const p = (async () => {
    const t0 = Date.now();
    try {
      let r = await fetchUpstream(fetchUrl);
      if (r.status >= 200 && r.status < 300 && transform) r = transform(r);
      const ok = r.status >= 200 && r.status < 300;
      note(host, ok, r.status);
      log('relay', r.status, `${Date.now() - t0}ms`, safeUrl(fetchUrl));
      if (ok) { const e = { ts: Date.now(), ...r }; cachePut(cacheKey, e); return { ...e, cache: 'miss' }; }
      if (hit && Date.now() - hit.ts < STALE_MAX) { health.get(host).staleServed++; return { ...hit, cache: 'stale' }; }
      return { ...r, ts: Date.now() };
    } catch (e) {
      const why = e.name === 'AbortError' ? 'timeout' : redact(e.message);
      note(host, false, 502, why);
      log('relay', 'ERR', `${Date.now() - t0}ms`, safeUrl(fetchUrl), why);
      if (hit && Date.now() - hit.ts < STALE_MAX) { health.get(host).staleServed++; return { ...hit, cache: 'stale' }; }
      // Plain text on purpose: the page treats it like a failed public proxy (r.json() throws → caught)
      return { ts: Date.now(), status: 502, type: 'text/plain; charset=utf-8', body: Buffer.from('relay: upstream failed (' + why + ')') };
    } finally { inflight.delete(cacheKey); }
  })();
  inflight.set(cacheKey, p);
  return p;
}

// FRED without a key: answer api.stlouisfed.org/fred/series/observations requests from the free
// fredgraph CSV, in the same JSON shape ({observations:[{date,value}]}, sort_order, limit).
function fredShim(u) {
  const id = (u.searchParams.get('series_id') || '').replace(/[^A-Z0-9_]/gi, '');
  const desc = (u.searchParams.get('sort_order') || 'asc') === 'desc';
  const limit = parseInt(u.searchParams.get('limit') || '0', 10);
  const csvUrl = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`;
  return {
    cacheKey: csvUrl, fetchUrl: csvUrl, host: 'fred.stlouisfed.org',
    finish: (r) => {
      if (r.status < 200 || r.status >= 300) return r;
      let obs = r.body.toString('utf8').split(/\r?\n/).slice(1).map(l => l.split(',')).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x[0] || ''))
        .map(([date, value]) => ({ date, value: value === '' ? '.' : value }));
      if (desc) obs.reverse();
      if (limit > 0) obs = obs.slice(0, limit);
      return { ...r, type: 'application/json', body: Buffer.from(JSON.stringify({ series_id: id, source: 'fredgraph.csv (keyless)', observations: obs })) };
    },
  };
}

// ---- static files: only the dashboard's own assets, never .env / data / server / .git ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp', '.gif': 'image/gif', '.md': 'text/plain; charset=utf-8' };
const BLOCKED_TOP = new Set(['.env', '.git', 'data', 'server', 'scripts', 'node_modules']);
function staticPath(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath).replace(/^\/+/, ''); } catch { return null; }
  if (!rel) rel = 'index.html';
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT + path.sep)) return null;
  const top = rel.split(/[\\/]/)[0];
  if (BLOCKED_TOP.has(top) || top.startsWith('.')) return null;
  if (!TYPES[path.extname(full).toLowerCase()]) return null;
  return full;
}
// Marks the page as served locally and tells it which keys .env provides (booleans only).
const localFlag = () => `<script>window.BTF_LOCAL=${JSON.stringify({ relay: '/api/relay', groq: '/api/groq', version: VERSION, keys: keyStatus(), sentinel: SENTINEL })};</script>`;

const startedAt = new Date();
let engine = null, history = null, breadth = null;
function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body);
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleRelay(req, res, url) {
  if (req.method !== 'GET') return send(res, 405, 'application/json', '{"error":"GET only"}');
  const target = url.searchParams.get('url') || '';
  const u = relayAllowed(target);
  if (!u) {
    log('relay', 'BLOCKED', safeUrl(target));
    return send(res, 403, 'application/json', JSON.stringify({ error: 'host not allowed', host: (() => { try { return new URL(target).host; } catch { return null; } })() }));
  }
  let cacheKey = u.href, fetchUrl = u.href, host = u.hostname, transform = null;
  const k = KEYED[u.hostname];
  if (k && u.searchParams.get(k.param) === SENTINEL) {
    const key = env(k.env);
    if (!key && u.hostname === 'api.stlouisfed.org') {
      const s = fredShim(u); ({ cacheKey, fetchUrl, host } = s);
      const raw = await relayGet(cacheKey, fetchUrl, host);   // cache the raw CSV once per series
      const r = s.finish(raw);
      return send(res, r.status, r.type, r.body, { 'X-Relay-Cache': raw.cache || '', 'X-Relay-Age': String(Math.round((Date.now() - (raw.ts || Date.now())) / 1000)) });
    }
    if (!key) return send(res, 400, 'text/plain; charset=utf-8', `relay: ${k.env} is not set in .env`);
    const real = new URL(u.href); real.searchParams.set(k.param, key); fetchUrl = real.href;
  }
  const r = await relayGet(cacheKey, fetchUrl, host, transform);
  return send(res, r.status, r.type, r.body, { 'X-Relay-Cache': r.cache || '', 'X-Relay-Age': String(Math.round((Date.now() - (r.ts || Date.now())) / 1000)) });
}

// Groq chat completions with the key from .env. Only this one endpoint, POST, JSON, size-capped.
async function handleGroq(req, res) {
  if (req.method !== 'POST') return send(res, 405, 'application/json', '{"error":"POST only"}');
  const key = env('GROQ_API_KEY');
  if (!key) return send(res, 400, 'application/json', JSON.stringify({ error: { message: 'GROQ_API_KEY is not set in .env' } }));
  let payload;
  try { payload = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8')); } catch { return send(res, 400, 'application/json', '{"error":{"message":"bad JSON"}}'); }
  payload.model = GROQ_MODEL;
  const t0 = Date.now();
  try {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 30000);
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }, body: JSON.stringify(payload) });
    clearTimeout(timer);
    const body = Buffer.from(await r.arrayBuffer());
    note('api.groq.com', r.ok, r.status, r.ok ? null : redact(body.toString('utf8').slice(0, 200)));
    log('groq', r.status, `${Date.now() - t0}ms`, GROQ_MODEL);
    return send(res, r.status, r.headers.get('content-type') || 'application/json', body);
  } catch (e) {
    note('api.groq.com', false, 502, e.name === 'AbortError' ? 'timeout' : redact(e.message));
    log('groq', 'ERR', `${Date.now() - t0}ms`, e.name === 'AbortError' ? 'timeout' : redact(e.message));
    return send(res, 502, 'application/json', JSON.stringify({ error: { message: 'Groq request failed' } }));
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/health') {
      let pageMtime = null; try { pageMtime = fs.statSync(path.join(ROOT, 'index.html')).mtimeMs; } catch {}
      let update = null; try { update = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'update.json'), 'utf8')); } catch {}
      return send(res, 200, 'application/json', JSON.stringify({ ok: true, version: VERSION, node: process.version, startedAt, uptimeSec: Math.round(process.uptime()), keys: keyStatus(), groqModel: GROQ_MODEL, pageMtime, update }));
    }
    if (url.pathname === '/api/sources') {
      const list = [...health.entries()].map(([host, h]) => ({ host, ...h, ttlSec: Math.round(ttlFor(host) / 1000) })).sort((a, b) => a.host.localeCompare(b.host));
      return send(res, 200, 'application/json', JSON.stringify({ now: Date.now(), sources: list }));
    }
    if (url.pathname === '/api/latest') {
      return send(res, 200, 'application/json', JSON.stringify({ latest: engine ? engine.latest() : null, engine: engine ? engine.status() : { enabled: false } }));
    }
    if (url.pathname === '/api/engine/run') {
      if (req.method !== 'POST') return send(res, 405, 'application/json', '{"error":"POST only"}');
      if (!engine) return send(res, 409, 'application/json', '{"error":"engine is off"}');
      const snap = await engine.runNow();
      return send(res, 200, 'application/json', JSON.stringify({ latest: snap, engine: engine.status() }));
    }
    if (url.pathname === '/api/history' || url.pathname === '/api/history.csv') {
      if (!history) return send(res, 503, 'application/json', '{"error":"history store not ready"}');
      const days = Math.min(36500, Math.max(1, parseInt(url.searchParams.get('days') || '90', 10) || 90));
      const fromDate = new Date(Date.now() - days * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      if (url.pathname.endsWith('.csv')) {
        return send(res, 200, 'text/csv; charset=utf-8', toCsv(history.daily(fromDate)), { 'Content-Disposition': `attachment; filename="btf-rating-history-${fromDate}.csv"` });
      }
      const all = url.searchParams.get('res') === 'all';
      const points = all ? history.range(new Date(Date.now() - days * 864e5).toISOString(), 5000) : history.daily(fromDate);
      return send(res, 200, 'application/json', JSON.stringify({ stats: history.stats(), kind: history.kind, res: all ? 'all' : 'daily', points }));
    }
    if (url.pathname === '/api/history/import') {
      // One-time import of the browser's own 30-day history (contrarianHistory), for days the engine hasn't covered
      if (req.method !== 'POST') return send(res, 405, 'application/json', '{"error":"POST only"}');
      if (!history) return send(res, 503, 'application/json', '{"error":"history store not ready"}');
      let body; try { body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')); } catch { return send(res, 400, 'application/json', '{"error":"bad JSON"}'); }
      let added = 0;
      for (const b of (Array.isArray(body.snapshots) ? body.snapshots : []).slice(0, 400)) {
        const ts = new Date(typeof b.ts === 'number' ? b.ts : Date.parse(b.ts));
        if (isNaN(ts) || typeof b.score !== 'number' || !isFinite(b.score)) continue;
        const iso = ts.toISOString(), day = ts.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        if (history.hasValidDay(day)) continue;
        history.insert({ ts: iso, score: Math.round(b.score * 1000) / 1000, valid: true, label: null,
          inputs: { spy: typeof b.spy === 'number' ? b.spy : null, vix: typeof b.vix === 'number' ? b.vix : null } }, 'browser');
        added++;
      }
      log('history', `imported ${added} day(s) from browser history`);
      return send(res, 200, 'application/json', JSON.stringify({ added }));
    }
    if (url.pathname === '/api/update/install') {
      // Install the update the dashboard showed you. Only from this dashboard itself: the request must be a JSON
      // POST whose Origin and Host are this local server (other websites can't send that without a preflight,
      // which this server never answers).
      const okHost = h => [`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(String(h || '').toLowerCase());
      const origin = req.headers.origin;
      if (req.method !== 'POST') return send(res, 405, 'application/json', '{"error":"POST only"}');
      if (!okHost(req.headers.host) || !origin || !okHost(origin.replace(/^http:\/\//, ''))) return send(res, 403, 'application/json', '{"error":"only this dashboard can install updates"}');
      if (!/^application\/json/i.test(req.headers['content-type'] || '')) return send(res, 415, 'application/json', '{"error":"JSON only"}');
      if (!process.send) return send(res, 409, 'application/json', '{"error":"start the dashboard with server/server.js to install updates"}');
      process.send({ type: 'install-update' });
      return send(res, 202, 'application/json', '{"ok":true}');
    }
    if (url.pathname === '/api/export') {
      // Everything the dashboard has computed from your data sources, in one file for review or analysis.
      // Contains readings and ratings only: API keys are never stored in these, and any key value is scrubbed anyway.
      const since = d => new Date(Date.now() - d * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const bundle = {
        about: 'BTF contrarian dashboard data export. latest = most recent full reading (every input and signal); dailyRatings = one rating per trading day (summary columns); dailySnapshots = full readings, one per day, for the last 30 days; breadth = S&P 500 breadth from all constituents; sources = data-source health. See PROJECT-BRIEF.md for what each field means.',
        exportedAt: new Date().toISOString(), version: VERSION,
        keysConfigured: keyStatus(),
        latest: engine ? engine.latest() : null,
        engine: engine ? engine.status() : null,
        dailyRatings: history ? history.daily(since(36500)) : [],
        dailySnapshots: history && history.dailyFull ? history.dailyFull(since(30)) : [],
        historyStats: history ? history.stats() : null,
        breadth: breadth ? breadth.result() : null,
        sources: [...health.entries()].map(([host, h]) => ({ host, ...h })).sort((a, b) => a.host.localeCompare(b.host)),
      };
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      return send(res, 200, 'application/json', redact(JSON.stringify(bundle, null, 1)), { 'Content-Disposition': `attachment; filename="btf-data-export-${day}.json"` });
    }
    if (url.pathname === '/api/breadth') {
      return send(res, 200, 'application/json', JSON.stringify({ result: breadth ? breadth.result() : null, status: breadth ? breadth.status() : { off: true } }));
    }
    if (url.pathname === '/api/breadth/run') {
      if (req.method !== 'POST') return send(res, 405, 'application/json', '{"error":"POST only"}');
      if (!breadth) return send(res, 409, 'application/json', '{"error":"breadth is off"}');
      breadth.runNow();   // runs in the background (~2 min); poll /api/breadth for status
      return send(res, 202, 'application/json', JSON.stringify({ status: breadth.status() }));
    }
    if (url.pathname === '/api/relay') return handleRelay(req, res, url);
    if (url.pathname === '/api/groq') return handleGroq(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
    const file = staticPath(url.pathname);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'text/plain', 'Not found');
    let body = fs.readFileSync(file);   // read on every request so `git pull` takes effect without a restart
    if (path.basename(file) === 'index.html') body = Buffer.from(body.toString('utf8').replace(/<head>/i, m => m + localFlag()));
    return send(res, 200, TYPES[path.extname(file).toLowerCase()], body);
  } catch (e) {
    log('error', req.method, url.pathname, redact(e.message));
    return send(res, 500, 'text/plain', 'Server error');
  }
});

// ---- --check: one request per data source, printed as a table ----
const CHECKS = [
  ['Yahoo — SPY daily',          'https://query1.finance.yahoo.com/v8/finance/chart/SPY?range=5d&interval=1d'],
  ['Yahoo — VIX daily',          'https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?range=5d&interval=1d'],
  ['Cboe — VIX history CSV',     'https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv'],
  ['FRED — HY spread (no key)',  'https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2'],
  ['CNN — Fear & Greed',         'https://production.dataviz.cnn.io/index/fearandgreed/graphdata'],
  ['Crypto Fear & Greed',        'https://api.alternative.me/fng/?limit=1'],
  ['CoinGecko — BTC',            'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd'],
  ['AAII — sentiment survey',    'https://www.aaii.com/sentimentsurvey/sent_results'],
  ['NAAIM — exposure index',     'https://www.naaim.org/programs/naaim-exposure-index/'],
  ['Polymarket',                 'https://gamma-api.polymarket.com/markets?limit=1'],
  ['StockTwits — SPY',           'https://api.stocktwits.com/api/2/streams/symbol/SPY.json'],
  ['S&P 500 list (Wikipedia)',   'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies'],
];
async function runCheck() {
  console.log(`BTF data-source check — Node ${process.version}\n`);
  let ok = 0;
  for (const [name, u] of CHECKS) {
    const t0 = Date.now();
    let r;
    try { r = await fetchUpstream(u); } catch (e) { r = { status: 'ERR', body: Buffer.alloc(0) }; }
    const good = r.status >= 200 && r.status < 300;
    if (good) ok++;
    let extra = '';
    if (good && u.includes('wikipedia')) { const { parseWikipedia } = await import('./breadth.js'); extra = `  → ${parseWikipedia(r.body.toString('utf8')).length} constituents parsed`; }
    console.log(`${good ? 'OK  ' : 'FAIL'}  ${name.padEnd(28)} ${String(r.status).padEnd(4)} ${String(Date.now() - t0).padStart(5)}ms  ${(r.body.length / 1024).toFixed(0)} KB${extra}`);
  }
  console.log(`\n${ok}/${CHECKS.length} sources reachable.` + (ok < CHECKS.length ? ' Some sites block automated requests or change their pages; the dashboard flags those inputs instead of breaking.' : ''));
  console.log('\nAPI keys in .env (values never shown):');
  const ks = keyStatus();
  const names = { alphavantage: 'ALPHA_VANTAGE_KEY', fred: 'FRED_API_KEY', finnhub: 'FINNHUB_KEY', twelvedata: 'TWELVE_DATA_KEY', marketaux: 'MARKETAUX_KEY', newsapi: 'NEWSAPI_KEY', groq: 'GROQ_API_KEY' };
  for (const [id, name] of Object.entries(names)) {
    const set = id === 'fred' ? !!env('FRED_API_KEY') : ks[id];
    console.log(`  ${set ? 'set    ' : 'not set'}  ${name}${id === 'fred' && !set ? '  (optional — keyless FRED CSV is used instead)' : ''}${id === 'groq' ? `  (model: ${GROQ_MODEL})` : ''}`);
  }
}

const major = parseInt(process.versions.node.split('.')[0], 10);
if (major < 22) { console.error(`Node ${process.version} is too old — install Node 22 or newer (Node 24 LTS recommended).`); process.exit(1); }

if (process.argv.includes('--check')) {
  runCheck().then(() => process.exit(0));
} else {
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use — is the dashboard already running? Set PORT in .env to use another port.`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    log(`BTF dashboard running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (Node ${process.version}, data dir ${DATA_DIR})`);
    // Headless engine: rates the market on a schedule even with no browser open (ENGINE=off to disable)
    // S&P 500 breadth from every constituent (BREADTH=off to disable)
    if (env('BREADTH').toLowerCase() !== 'off') {
      breadth = createBreadth({ dataDir: DATA_DIR, get: fetchUpstream, log });
      breadth.start();
    }
    openHistory(DATA_DIR, log).then(h => {
      history = h;
      if (env('ENGINE').toLowerCase() !== 'off') {
        engine = createEngine({ root: ROOT, port: PORT, dataDir: DATA_DIR, version: VERSION, keyStatus, sentinel: SENTINEL, log });
        engine.onSnapshot(snap => history.insert(snap, 'engine'));          // every run → rating history
        setTimeout(() => engine.start().catch(e => log('engine', 'start failed', e.message)), 5000);
      }
    }).catch(e => log('history', 'failed to open', e.message));
  });
  const shutdown = () => { try { breadth && breadth.stop(); } catch {} try { engine && engine.stop(); } catch {} try { history && history.close(); } catch {} process.exit(0); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  // Started by the supervisor (server/server.js): stop when it goes away, restart when it asks
  if (process.send) {
    process.on('disconnect', shutdown);
    process.on('message', m => { if (m === 'shutdown') shutdown(); });
  }
}
