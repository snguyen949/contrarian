// BTF local server — serves the dashboard and relays its data requests.
//
//   node server/server.js            start the server (http://127.0.0.1:8787)
//   node server/server.js --check    test every data source once and exit
//
// No dependencies: Node 22+ built-ins only. API keys and data never leave this machine:
// the relay only forwards GET requests to the allowlisted data providers below.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

// ---- config (.env in the repo root, optional) ----
const ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(ENV_FILE)) {
  try { process.loadEnvFile(ENV_FILE); } catch (e) { console.error('[env] could not read .env:', e.message); }
}
const PORT = parseInt(process.env.PORT || '8787', 10);
const HOST = process.env.HOST || '127.0.0.1';          // localhost only; Tailscale serve proxies to this later
const VERSION = '1.0.0';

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
const EXTRA_HOSTS = new Set((process.env.RELAY_EXTRA_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const RELAY_TIMEOUT_MS = 15000;
const RELAY_MAX_BYTES = 15 * 1024 * 1024;
const CACHE_MS = 30 * 1000;            // identical requests within 30s share one upstream call
const cache = new Map();               // url -> {ts, status, type, body}
const inflight = new Map();            // url -> Promise

// ---- logging: never write query strings (they carry API keys) ----
fs.mkdirSync(DATA_DIR, { recursive: true });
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

function relayAllowed(target) {
  let u;
  try { u = new URL(target); } catch { return null; }
  if (EXTRA_HOSTS.has(u.host) && (u.protocol === 'http:' || u.protocol === 'https:')) return u;
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  return RELAY_HOSTS.has(u.hostname) ? u : null;
}

async function upstream(target) {
  const hit = cache.get(target);
  if (hit && Date.now() - hit.ts < CACHE_MS) return { ...hit, cached: true };
  if (inflight.has(target)) return inflight.get(target);
  const p = (async () => {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), RELAY_TIMEOUT_MS);
    try {
      const r = await fetch(target, {
        signal: ctrl.signal, redirect: 'follow',
        headers: { 'User-Agent': UA, 'Accept': 'application/json,text/csv,text/html;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
      });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > RELAY_MAX_BYTES) throw new Error('response too large');
      const res = { ts: Date.now(), status: r.status, type: r.headers.get('content-type') || 'application/octet-stream', body: buf };
      if (r.ok) cache.set(target, res);
      log('relay', r.status, `${Date.now() - t0}ms`, safeUrl(target));
      return res;
    } catch (e) {
      log('relay', 'ERR', `${Date.now() - t0}ms`, safeUrl(target), e.name === 'AbortError' ? 'timeout' : e.message);
      // Plain text on purpose: the page treats it like a failed public proxy (r.json() throws → caught)
      return { ts: Date.now(), status: 502, type: 'text/plain; charset=utf-8', body: Buffer.from('relay: upstream failed (' + (e.name === 'AbortError' ? 'timeout' : e.message) + ')') };
    } finally {
      clearTimeout(timer);
      inflight.delete(target);
    }
  })();
  inflight.set(target, p);
  if (cache.size > 500) { const old = Date.now() - CACHE_MS; for (const [k, v] of cache) if (v.ts < old) cache.delete(k); }
  return p;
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
// Marks the page as served locally; index.html then routes its requests through /api/relay.
const LOCAL_FLAG = `<script>window.BTF_LOCAL={relay:'/api/relay',version:'${VERSION}'};</script>`;

const startedAt = new Date();
function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/health') {
      return send(res, 200, 'application/json', JSON.stringify({ ok: true, version: VERSION, node: process.version, startedAt, uptimeSec: Math.round(process.uptime()) }));
    }
    if (url.pathname === '/api/relay') {
      if (req.method !== 'GET') return send(res, 405, 'application/json', '{"error":"GET only"}');
      const target = url.searchParams.get('url') || '';
      const u = relayAllowed(target);
      if (!u) { log('relay', 'BLOCKED', safeUrl(target)); return send(res, 403, 'application/json', JSON.stringify({ error: 'host not allowed', host: (() => { try { return new URL(target).host; } catch { return null; } })() })); }
      const r = await upstream(u.href);
      return send(res, r.status, r.type, r.body, r.cached ? { 'X-Relay-Cache': 'hit' } : {});
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
    const file = staticPath(url.pathname);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'text/plain', 'Not found');
    let body = fs.readFileSync(file);   // read on every request so `git pull` takes effect without a restart
    if (path.basename(file) === 'index.html') body = Buffer.from(body.toString('utf8').replace(/<head>/i, m => m + LOCAL_FLAG));
    return send(res, 200, TYPES[path.extname(file).toLowerCase()], body);
  } catch (e) {
    log('error', req.method, url.pathname, e.message);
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
];
async function runCheck() {
  console.log(`BTF data-source check — Node ${process.version}\n`);
  let ok = 0;
  for (const [name, u] of CHECKS) {
    const t0 = Date.now();
    const r = await upstream(u);
    const good = r.status >= 200 && r.status < 300;
    if (good) ok++;
    console.log(`${good ? 'OK  ' : 'FAIL'}  ${name.padEnd(28)} ${String(r.status).padEnd(4)} ${String(Date.now() - t0).padStart(5)}ms  ${(r.body.length / 1024).toFixed(0)} KB`);
  }
  console.log(`\n${ok}/${CHECKS.length} sources reachable.` + (ok < CHECKS.length ? ' Some sites block automated requests or change their pages; the dashboard flags those inputs instead of breaking.' : ''));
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
  server.listen(PORT, HOST, () => log(`BTF dashboard running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (Node ${process.version}, data dir ${DATA_DIR})`));
}
