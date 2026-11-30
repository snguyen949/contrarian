// BTF headless engine — runs the dashboard's own scoring code on the server, with no browser open.
//
// The rating formula lives in one place: index.html. Instead of a second copy of the scoring (which
// could drift), the engine loads index.html's main script into a sandbox with a minimal, screen-less
// document, routes its data requests through this server's relay (same keys, cache and stale
// fallback as the browser), and calls the page's own fetchAllData() / recalcScore() on a schedule.
// Each run produces a snapshot of the rating; phase 4 stores those in a local database.

import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';

const MARKET_MIN = 5, OFFHOURS_MIN = 60;              // run cadence (minutes)
const RECYCLE_MS = 24 * 60 * 60 * 1000;               // rebuild the sandbox daily (state persists on disk)

// Minimal screen-less DOM: every element accepts writes; elements are kept by id so the engine
// can read back what the page rendered (e.g. the score label).
function makeDocument() {
  const byId = new Map();
  const mk = () => {
    const el = {
      style: {}, dataset: {}, attributes: {}, value: '', checked: false, disabled: false, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      _html: '', _text: '',
      set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; },
      set textContent(v) { this._text = String(v); }, get textContent() { return this._text; },
      get innerText() { return this._text || this._html.replace(/<[^>]+>/g, ' '); },
      appendChild(c) { this.children.push(c); return c; }, removeChild() {}, remove() {}, prepend() {}, append() {},
      setAttribute(k, v) { this.attributes[k] = v; }, getAttribute(k) { return this.attributes[k] ?? null; }, removeAttribute(k) { delete this.attributes[k]; },
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
      querySelector() { return mk(); }, querySelectorAll() { return []; }, closest() { return null; },
      insertAdjacentHTML() {}, focus() {}, blur() {}, click() {}, scrollIntoView() {}, scrollTo() {},
      getBoundingClientRect() { return { width: 600, height: 300, top: 0, left: 0, right: 600, bottom: 300 }; },
      getContext() { return new Proxy({}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 0 }) : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}) }); },
      offsetWidth: 600, offsetHeight: 300, clientWidth: 600, clientHeight: 300, scrollHeight: 300,
    };
    return el;
  };
  return {
    byId,
    getElementById(id) { if (!byId.has(id)) byId.set(id, mk()); return byId.get(id); },
    querySelector() { return mk(); }, querySelectorAll() { return []; }, getElementsByClassName() { return []; }, getElementsByTagName() { return []; },
    createElement() { return mk(); }, createElementNS() { return mk(); }, createTextNode() { return mk(); },
    addEventListener() {}, removeEventListener() {},
    body: mk(), documentElement: mk(), head: mk(), readyState: 'complete', cookie: '', title: 'BTF', write() {},
  };
}

// localStorage backed by a JSON file in data/ (the engine's own state: score history, bottom tracker, caches)
function makeStorage(file, log) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let dirty = false;
  const flush = () => { if (!dirty) return; dirty = false; try { fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); } catch (e) { log('engine', 'storage write failed', e.message); } };
  const t = setInterval(flush, 10000); t.unref();
  const api = {
    getItem: k => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); dirty = true; },
    removeItem: k => { delete data[k]; dirty = true; },
    clear: () => { data = {}; dirty = true; },
    key: i => Object.keys(data)[i] ?? null,
    get length() { return Object.keys(data).length; },
  };
  return { api, flush };
}

function extractMainScript(html) {
  const lines = html.split(/\r?\n/);
  const a = lines.findIndex(l => l.trim() === '<script>');
  const b = lines.findIndex((l, i) => i > a && l.trim() === '</script>');
  if (a < 0 || b < 0) throw new Error('main <script> block not found in index.html');
  return lines.slice(a + 1, b).join('\n');
}

const SNAPSHOT_JS = `(() => {
  const p = pulseState;
  const cm = p.scoreClusterMax || computeClusterMax();
  const br = p.bearRisk || null, bc = p.bottomChecklist || null;
  const num = v => (typeof v === 'number' && isFinite(v)) ? Math.round(v * 1000) / 1000 : (v == null ? null : (isFinite(parseFloat(v)) ? Math.round(parseFloat(v) * 1000) / 1000 : null));
  let regime = null; try { regime = classifyRegime(); } catch (e) {}
  return {
    score: num(p.score), label: document.getElementById('score-label').textContent || null,
    buyGate: !!p.scoreBuyGate, regime,
    clusters: Object.fromEntries(CLUSTERS.map(k => [k, num(cm[k])])),
    bonuses: { boost: num(p.scoreBoost), tripleConfluence: num(p.scoreTcBonus), geo: num(p.scoreGeoBonus), bottomState: num(p.scoreBsBonus),
               velocity: num(p.scoreVelBoost), m2Mult: num(p.m2Multiplier), ftMult: num(p.scoreFtMult) },
    bearRisk: br ? { regime: br.regime, warnings: br.count, known: br.known, stage: br.stage,
                     creditHealing: br.healing ? br.healing.on : null, trendRepair: br.trend ? br.trend.on : null,
                     on: br.warns.filter(w => w.on).map(w => w.id) } : null,
    checklist: bc ? { active: bc.active, lowDate: bc.lowDate, forming: bc.forming, confirmed: bc.confirmed, undercut: bc.undercut,
                      signs: bc.signs.map(s => s.status) } : null,
    inputs: { spy: num(p.spyPrice), spyChange: num(p.spyChange), vix: num(p.vix), vixRatio: num(p.vixRatio), skew: num(p.skew),
              cnnFG: num(p.cnnFG), cryptoFG: num(p.cryptoFG), aaiiBear: num(p.aaiiBear), naaim: num(p.naaimExposure), putCall: num(p.putCallRatio),
              hySpread: num(p.hySpreads), igSpread: num(p.igSpreads), nfci: num(p.nfci), pctAbove200: num(p.pctAbove200dma),
              spyPctFromATH: num(p.spyPctFromATH), spyPct200: num(p.spyPct200), rsi10dLow: num(p.spyRsiMin10), weeklyRsi3wLow: num(p.spyWeeklyRsiMin),
              vixPeak10d: p.vixDecay ? num(p.vixDecay.peak) : null, vixDecayPct: p.vixDecay ? num(p.vixDecay.pct) : null,
              capitulationVol: p.capHist ? num(p.capHist.ratio) : null, m2YoY: num(p.m2YoY), unemployment: num(p.unemployment) },
    signals: signals.map(s => { let sc = 0, r = null; try { sc = s.score(); } catch (e) {} try { r = s.reading(); } catch (e) {}
                                return { id: s.id, cluster: s.cluster, score: num(Math.min(sc, s.cluster ? 1 : 9)), reading: r == null ? null : String(r) }; }),
  };
})()`;

export function createEngine({ root, port, dataDir, version, keyStatus, sentinel, log }) {
  const stateFile = path.join(dataDir, 'engine-state.json');
  const latestFile = path.join(dataDir, 'latest.json');
  const status = { enabled: true, runs: 0, errors: 0, lastRunAt: null, lastOkAt: null, lastError: null, nextRunAt: null, lastDurationMs: null, builtAt: null };
  let ctx = null, storage = null, latest = null, timer = null, running = false, builtMtime = 0;
  const pageFile = path.join(root, 'index.html');
  try { latest = JSON.parse(fs.readFileSync(latestFile, 'utf8')); } catch {}
  const listeners = [];

  function build() {
    if (storage) storage.flush();
    storage = makeStorage(stateFile, log);
    const document = makeDocument();
    const origin = `http://127.0.0.1:${port}`;
    const sandboxFetch = (input, init = {}) => {
      let url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('/')) url = origin + url;      // relayed requests → this server
      return fetch(url, init);
    };
    let errCount = 0;
    const quietConsole = {
      log() {}, info() {}, debug() {}, warn() {},
      error: (...a) => { if (errCount++ < 20) log('engine', 'page error:', a.map(x => (x && x.message) || String(x)).join(' ').slice(0, 200)); },
    };
    const sandbox = {
      document, console: quietConsole, fetch: sandboxFetch, localStorage: storage.api, sessionStorage: makeStorage(path.join(dataDir, '.session-unused.json'), log).api,
      navigator: { userAgent: 'BTF-engine', language: 'en-US', onLine: true },
      location: { origin, href: origin + '/', protocol: 'http:', host: `127.0.0.1:${port}`, hostname: '127.0.0.1', pathname: '/', search: '', hash: '', reload() {} },
      setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref?.(); return t; }, clearTimeout,
      setInterval: () => 0, clearInterval: () => {},                       // the engine drives refreshes itself
      requestAnimationFrame: fn => { const t = setTimeout(fn, 16); t.unref?.(); return t; }, cancelAnimationFrame: clearTimeout,
      queueMicrotask, structuredClone, AbortController, AbortSignal, URL, URLSearchParams, TextEncoder, TextDecoder, Blob, FormData, Headers, Request, Response,
      alert() {}, confirm() { return false; }, prompt() { return null; }, open() { return null; },
      matchMedia: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
      Notification: Object.assign(function () {}, { permission: 'denied', requestPermission: async () => 'denied' }),
      Audio: function () { return { play: async () => {}, pause() {} }; }, Image: function () { return {}; },
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; }, scrollTo() {},
      innerWidth: 1280, innerHeight: 900, devicePixelRatio: 1, performance: { now: () => performance.now() },
      BTF_LOCAL: { relay: '/api/relay', groq: '/api/groq', version, keys: keyStatus(), sentinel, headless: true },
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
    const c = vm.createContext(sandbox, { name: 'btf-engine' });
    builtMtime = fs.statSync(pageFile).mtimeMs;
    const code = extractMainScript(fs.readFileSync(pageFile, 'utf8'));
    vm.runInContext(code, c, { filename: 'index.html#main', timeout: 30000 });   // runs the page's init (incl. a first fetch)
    ctx = c; status.builtAt = new Date().toISOString();
    log('engine', 'sandbox built from index.html');
  }

  const inCtx = (js) => vm.runInContext(js, ctx, { timeout: 30000 });

  async function run(reason) {
    if (running) return latest;
    running = true; const t0 = Date.now();
    status.runs++; status.lastRunAt = new Date().toISOString();
    try {
      // Rebuild daily, and whenever index.html changed (e.g. after `git pull`) so the engine always
      // runs the same code the browser loads
      let changed = false; try { changed = fs.statSync(pageFile).mtimeMs !== builtMtime; } catch {}
      if (!ctx || changed || Date.now() - Date.parse(status.builtAt) > RECYCLE_MS) build();
      // Same sequence the page runs on a refresh: full fetch, then the daily-history layer, then score
      await inCtx('(async()=>{ while(typeof isFetching!=="undefined" && isFetching) await new Promise(r=>setTimeout(r,250)); await fetchAllData(); await updateHistoryLayer(false); recalcScore(); propagateData(); })()');
      const snap = inCtx(SNAPSHOT_JS);
      snap.ts = new Date().toISOString(); snap.reason = reason; snap.engineVersion = version;
      // Data coverage: without SPY and VIX the score is meaningless (it would read as "no fear")
      const inp = snap.inputs || {};
      snap.coverage = Object.values(inp).filter(v => v != null).length + '/' + Object.keys(inp).length;
      snap.valid = inp.spy != null && inp.vix != null;
      latest = snap; status.lastOkAt = snap.ts; status.lastError = null;
      try { fs.writeFileSync(latestFile, JSON.stringify(snap)); } catch {}
      storage.flush();
      log('engine', `run ${snap.valid ? 'ok' : 'INCOMPLETE (no SPY/VIX data)'} (${reason}) score ${snap.score} · ${snap.label} · inputs ${snap.coverage} · ${Date.now() - t0}ms`);
      for (const fn of listeners) { try { await fn(snap); } catch (e) { log('engine', 'listener error', e.message); } }
    } catch (e) {
      status.errors++; status.lastError = String(e && e.message || e).slice(0, 300);
      log('engine', 'run FAILED', status.lastError);
      ctx = null;                                     // rebuild next time
    } finally {
      status.lastDurationMs = Date.now() - t0; running = false;
    }
    return latest;
  }

  function minutesUntilNext() {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());
    const g = k => p.find(x => x.type === k)?.value;
    const mins = (parseInt(g('hour'), 10) % 24) * 60 + parseInt(g('minute'), 10);
    const weekday = !['Sat', 'Sun'].includes(g('weekday'));
    return weekday && mins >= 9 * 60 + 25 && mins <= 16 * 60 + 20 ? MARKET_MIN : OFFHOURS_MIN;
  }
  function schedule() {
    const m = parseFloat(process.env.ENGINE_INTERVAL_MIN || '') || minutesUntilNext();
    status.nextRunAt = new Date(Date.now() + m * 60000).toISOString();
    timer = setTimeout(async () => { await run('scheduled'); schedule(); }, m * 60000);
  }

  return {
    status: () => ({ ...status, running }),
    latest: () => latest,
    onSnapshot: fn => listeners.push(fn),
    async start() { await run('startup'); schedule(); },
    runNow: () => run('manual'),
    stop() { clearTimeout(timer); if (storage) storage.flush(); },
  };
}
