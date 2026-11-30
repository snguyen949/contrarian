// BTF market breadth — computed locally from every S&P 500 stock.
//
// Constituents: Wikipedia's "List of S&P 500 companies" (fallback: datasets/s-and-p-500-companies CSV
// on GitHub), refreshed weekly. Prices: Yahoo daily bars per stock — 2 years on first run, then only
// recent days. Refreshed at 10:30, 13:30 and 16:35 ET on weekdays, and at startup when stale.
// Everything is stored in data/ (sp500.json, breadth-bars.json, breadth.json).
//
// Note on history: today's constituent list is used for the whole window, so older breadth readings
// carry survivorship bias (stocks that left the index aren't counted). Fine for the current read;
// not suitable for backtesting.

import fs from 'node:fs';
import path from 'node:path';

const WIKI_URL = 'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies';
const CSV_URL = 'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv';
const LIST_TTL = 7 * 24 * 3600e3;
const KEEP_BARS = 520;               // ~2 years of trading days
const SERIES_DAYS = 260;             // breadth series returned to the page (~1 year)
const CONCURRENCY = 5, SPACING_MS = 120;

const etDate = ts => new Date(ts * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const decode = s => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ');
const cellText = h => decode(h.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

// ---- constituents ----
export function parseWikipedia(html) {
  const start = html.search(/<table[^>]*id="constituents"/i);
  if (start < 0) return [];
  const end = html.indexOf('</table>', start);
  const table = html.slice(start, end);
  const out = [];
  for (const tr of table.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => cellText(m[1]));
    if (cells.length < 3) continue;
    const sym = cells[0].toUpperCase();
    if (!/^[A-Z][A-Z.\-]{0,6}$/.test(sym)) continue;
    out.push({ s: sym, name: cells[1], sector: cells[2] });
  }
  return out;
}
export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split(',').map(h => h.trim().toLowerCase());
  const iS = head.indexOf('symbol'), iN = head.findIndex(h => h === 'security' || h === 'name'), iG = head.findIndex(h => h.includes('sector'));
  const out = [];
  for (const l of lines) {
    const cols = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
    const sym = (cols[iS] || '').trim().toUpperCase();
    if (/^[A-Z][A-Z.\-]{0,6}$/.test(sym)) out.push({ s: sym, name: cols[iN] || '', sector: cols[iG] || '' });
  }
  return out;
}
const yahooSym = s => s.replace(/\./g, '-');      // BRK.B → BRK-B

// ---- breadth math (pure; exported for tests) ----
export function computeBreadth(bars, list, spy) {
  const syms = Object.keys(bars).filter(s => bars[s].d.length > 30);
  const dateSet = new Set(); syms.forEach(s => bars[s].d.forEach(d => dateSet.add(d)));
  let dates = [...dateSet].sort();
  // only dates that most constituents traded on (drops holidays / partial data)
  const countOn = new Map(); syms.forEach(s => bars[s].d.forEach(d => countOn.set(d, (countOn.get(d) || 0) + 1)));
  dates = dates.filter(d => countOn.get(d) >= syms.length * 0.8);
  const idxOf = {}; syms.forEach(s => { const m = new Map(); bars[s].d.forEach((d, i) => m.set(d, i)); idxOf[s] = m; });
  const sma = (c, i, n) => { if (i < n - 1) return null; let t = 0; for (let k = i - n + 1; k <= i; k++) t += c[k]; return t / n; };
  const out = { d: [], adv: [], dec: [], pct20: [], pct50: [], pct200: [], nh: [], nl: [], ad: [], mcclellan: [], zweig: [], downVolPct: [], ew: [], n: [] };
  let ad = 0, e19 = null, e39 = null, z = null, ew = 100;
  const from = Math.max(1, dates.length - SERIES_DAYS - 40);
  for (let t = from; t < dates.length; t++) {
    const d = dates[t];
    let adv = 0, dec = 0, upV = 0, dnV = 0, a20 = 0, n20 = 0, a50 = 0, n50 = 0, a200 = 0, n200 = 0, nh = 0, nl = 0, rets = 0, nr = 0, n = 0;
    for (const s of syms) {
      const i = idxOf[s].get(d); if (i == null || i < 1) continue;
      const c = bars[s].c, v = bars[s].v;
      if (c[i] == null || c[i - 1] == null) continue;
      n++;
      const ch = c[i] - c[i - 1];
      if (ch > 0) { adv++; upV += v[i] || 0; } else if (ch < 0) { dec++; dnV += v[i] || 0; }
      rets += ch / c[i - 1]; nr++;
      const m20 = sma(c, i, 20), m50 = sma(c, i, 50), m200 = sma(c, i, 200);
      if (m20 != null) { n20++; if (c[i] > m20) a20++; }
      if (m50 != null) { n50++; if (c[i] > m50) a50++; }
      if (m200 != null) { n200++; if (c[i] > m200) a200++; }
      if (i >= 252) { let hi = -Infinity, lo = Infinity; for (let k = i - 252; k < i; k++) { if (c[k] > hi) hi = c[k]; if (c[k] < lo) lo = c[k]; } if (c[i] > hi) nh++; else if (c[i] < lo) nl++; }
    }
    if (!n) continue;
    const net = adv - dec; ad += net;
    e19 = e19 == null ? net : e19 + 0.1 * (net - e19);          // McClellan: 19- and 39-day EMAs of net advances
    e39 = e39 == null ? net : e39 + 0.05 * (net - e39);
    const ratio = adv + dec ? adv / (adv + dec) : 0.5;
    z = z == null ? ratio : z + (2 / 11) * (ratio - z);        // Zweig: 10-day EMA of advancing share
    ew *= 1 + (nr ? rets / nr : 0);
    if (t < dates.length - SERIES_DAYS) continue;              // warm-up rows not returned
    out.d.push(d); out.adv.push(adv); out.dec.push(dec); out.n.push(n);
    out.pct20.push(n20 ? a20 / n20 * 100 : null); out.pct50.push(n50 ? a50 / n50 * 100 : null); out.pct200.push(n200 ? a200 / n200 * 100 : null);
    out.nh.push(nh); out.nl.push(nl); out.ad.push(ad); out.mcclellan.push(Math.round((e19 - e39) * 10) / 10); out.zweig.push(Math.round(z * 1000) / 1000);
    out.downVolPct.push(upV + dnV ? dnV / (upV + dnV) * 100 : null); out.ew.push(Math.round(ew * 100) / 100);
  }
  const L = out.d.length - 1;
  if (L < 0) return null;
  // Events: Zweig breadth thrust (EMA from <0.40 to >0.615 within 10 sessions), 90% down / up days
  const thrusts = [], down90 = [], up90 = [];
  let armed = true;                    // one thrust per washout: re-arms only after the EMA drops below 0.40 again
  for (let k = 0; k <= L; k++) {
    if (out.zweig[k] < 0.40) armed = true;
    if (armed && out.zweig[k] > 0.615) { for (let j = Math.max(0, k - 10); j < k; j++) if (out.zweig[j] < 0.40) { thrusts.push(out.d[k]); armed = false; break; } }
    if (out.downVolPct[k] != null && out.downVolPct[k] >= 90) down90.push(out.d[k]);
    if (out.downVolPct[k] != null && out.downVolPct[k] <= 10) up90.push(out.d[k]);
  }
  const uniq = a => a.filter((x, i) => a.indexOf(x) === i);
  // Sector breadth (latest)
  const bySector = new Map();
  const last = out.d[L];
  for (const row of list) {
    const b = bars[row.s]; if (!b) continue; const i = idxOf[row.s]?.get(last); if (i == null) continue;
    const c = b.c, m50 = sma(c, i, 50), m200 = sma(c, i, 200);
    const g = bySector.get(row.sector || 'Other') || { sector: row.sector || 'Other', n: 0, a50: 0, a200: 0, n200: 0 };
    g.n++; if (m50 != null && c[i] > m50) g.a50++; if (m200 != null) { g.n200++; if (c[i] > m200) g.a200++; }
    bySector.set(g.sector, g);
  }
  const sectors = [...bySector.values()].map(g => ({ sector: g.sector, n: g.n, pct50: g.n ? Math.round(g.a50 / g.n * 1000) / 10 : null, pct200: g.n200 ? Math.round(g.a200 / g.n200 * 1000) / 10 : null }))
    .sort((a, b) => (b.pct200 ?? -1) - (a.pct200 ?? -1));
  const r1 = x => x == null ? null : Math.round(x * 10) / 10;
  const ewRet = k => (L - k >= 0 ? (out.ew[L] / out.ew[L - k] - 1) * 100 : null);
  let spyRet21 = null;
  if (spy && spy.d && spy.c) { const j = spy.d.lastIndexOf(last); if (j >= 21) spyRet21 = (spy.c[j] / spy.c[j - 21] - 1) * 100; }
  return {
    asOf: last, constituents: list.length, covered: out.n[L],
    latest: { pct20: r1(out.pct20[L]), pct50: r1(out.pct50[L]), pct200: r1(out.pct200[L]), newHighs: out.nh[L], newLows: out.nl[L],
      adv: out.adv[L], dec: out.dec[L], mcclellan: out.mcclellan[L], zweig: out.zweig[L], downVolPct: r1(out.downVolPct[L]),
      ew1m: r1(ewRet(21)), spy1m: r1(spyRet21) },
    events: { zweigThrust: uniq(thrusts), down90: down90.slice(-20), up90: up90.slice(-20) },
    sectors,
    series: { d: out.d, pct20: out.pct20.map(r1), pct50: out.pct50.map(r1), pct200: out.pct200.map(r1), nh: out.nh, nl: out.nl, ad: out.ad,
      mcclellan: out.mcclellan, zweig: out.zweig, downVolPct: out.downVolPct.map(r1), ew: out.ew },
  };
}

// ---- service ----
export function createBreadth({ dataDir, get, log }) {
  const listFile = path.join(dataDir, 'sp500.json'), barsFile = path.join(dataDir, 'breadth-bars.json'), outFile = path.join(dataDir, 'breadth.json');
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const write = (f, o) => { try { fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); } catch (e) { log('breadth', 'write failed', e.message); } };
  let list = read(listFile), store = read(barsFile) || { bars: {} }, result = read(outFile);
  const status = { running: false, lastRunAt: null, lastOkAt: result ? result.computedAt : null, lastError: null, progress: null, listSource: list ? list.source : null };
  let timer = null;

  async function refreshList() {
    if (list && Date.now() - list.ts < LIST_TTL && list.items?.length > 450) return list;
    let items = [], source = null;
    try { const r = await get(WIKI_URL); if (r.status === 200) { items = parseWikipedia(r.body.toString('utf8')); source = 'wikipedia'; } } catch (e) { log('breadth', 'wikipedia failed', e.message); }
    if (items.length < 450) {
      try { const r = await get(CSV_URL); if (r.status === 200) { items = parseCsv(r.body.toString('utf8')); source = 'github-datasets'; } } catch (e) { log('breadth', 'csv failed', e.message); }
    }
    if (items.length >= 450 && items.length <= 520) { list = { ts: Date.now(), source, items }; write(listFile, list); status.listSource = source; log('breadth', `constituents: ${items.length} from ${source}`); }
    else if (!list) throw new Error(`could not load the S&P 500 list (got ${items.length})`);
    else log('breadth', `constituent refresh failed (${items.length}); keeping the cached list`);
    return list;
  }

  async function fetchBars(sym, range) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const host = attempt % 2 ? 'query2' : 'query1';
      try {
        const r = await get(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym(sym))}?range=${range}&interval=1d`);
        if (r.status === 429) { await sleep(8000 * (attempt + 1)); continue; }
        if (r.status !== 200) continue;
        const res = JSON.parse(r.body.toString('utf8'))?.chart?.result?.[0]; if (!res || !res.timestamp) return null;
        const q = res.indicators.quote[0], out = { d: [], c: [], v: [] };
        res.timestamp.forEach((t, i) => { if (q.close[i] == null) return; out.d.push(etDate(t)); out.c.push(Math.round(q.close[i] * 10000) / 10000); out.v.push(q.volume?.[i] ?? 0); });
        return out;
      } catch { await sleep(1000); }
    }
    return null;
  }
  function merge(old, add) {
    if (!old) return add;
    const m = new Map(); old.d.forEach((d, i) => m.set(d, [old.c[i], old.v[i]])); add.d.forEach((d, i) => m.set(d, [add.c[i], add.v[i]]));
    const ds = [...m.keys()].sort().slice(-KEEP_BARS);
    return { d: ds, c: ds.map(d => m.get(d)[0]), v: ds.map(d => m.get(d)[1]) };
  }

  async function run(reason) {
    if (status.running) return result;
    status.running = true; status.lastRunAt = new Date().toISOString(); status.lastError = null;
    const t0 = Date.now();
    try {
      const L = await refreshList();
      const syms = L.items.map(x => x.s);
      const keep = new Set(syms); for (const s of Object.keys(store.bars)) if (!keep.has(s)) delete store.bars[s];
      let i = 0, ok = 0, fail = 0;
      status.progress = `0/${syms.length}`;
      const worker = async () => {
        while (i < syms.length) {
          const s = syms[i++];
          const have = store.bars[s];
          const r = await fetchBars(s, have && have.d.length > 250 ? '1mo' : '2y');
          if (r && r.d.length) { store.bars[s] = merge(have, r); ok++; } else fail++;
          status.progress = `${ok + fail}/${syms.length}`;
          await sleep(SPACING_MS);
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      const spy = await fetchBars('SPY', '2y');
      store.updated = new Date().toISOString(); write(barsFile, store);
      const b = computeBreadth(store.bars, L.items, spy);
      if (!b) throw new Error('not enough price data to compute breadth');
      result = { ...b, computedAt: new Date().toISOString(), listSource: L.source, fetched: ok, failed: fail };
      write(outFile, result);
      status.lastOkAt = result.computedAt;
      log('breadth', `run ok (${reason}): ${ok}/${syms.length} stocks updated, ${fail} failed · ${b.asOf} · ${b.latest.pct200}% above 200-DMA · ${Math.round((Date.now() - t0) / 1000)}s`);
    } catch (e) {
      status.lastError = String(e.message || e).slice(0, 300);
      log('breadth', 'run FAILED', status.lastError);
    } finally { status.running = false; status.progress = null; }
    return result;
  }

  // 10:30, 13:30 and 16:35 ET on weekdays; at startup when the last result is older than 20 hours
  function nextRunDelay() {
    const slots = [[10, 30], [13, 30], [16, 35]];
    for (let add = 0; add < 8 * 24 * 60; add += 1) {
      const t = new Date(Date.now() + add * 60000);
      const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(t);
      const g = k => p.find(x => x.type === k)?.value;
      if (['Sat', 'Sun'].includes(g('weekday'))) continue;
      const h = parseInt(g('hour'), 10) % 24, m = parseInt(g('minute'), 10);
      if (add > 0 && slots.some(([sh, sm]) => sh === h && sm === m)) return add * 60000;
    }
    return 6 * 3600e3;
  }
  function schedule() { const ms = nextRunDelay(); status.nextRunAt = new Date(Date.now() + ms).toISOString(); timer = setTimeout(async () => { await run('scheduled'); schedule(); }, ms); timer.unref?.(); }

  return {
    status: () => ({ ...status }),
    result: () => result,
    runNow: () => run('manual'),
    start() {
      const stale = !result || Date.now() - Date.parse(result.computedAt) > 20 * 3600e3;
      if (stale) setTimeout(() => run('startup'), 15000);
      schedule();
    },
    stop() { clearTimeout(timer); },
  };
}
