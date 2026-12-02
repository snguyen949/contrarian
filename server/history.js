// BTF rating history — every engine snapshot, stored locally in data/history.db (SQLite, built into
// Node 22+). Falls back to an append-only JSON-lines file if node:sqlite isn't available.
//
// Rows keep the full snapshot JSON for 30 days; older rows keep the summary columns only, so the
// database stays small (~10 MB/year at a 5-minute cadence).

import fs from 'node:fs';
import path from 'node:path';

const FULL_JSON_DAYS = 30;
const etDate = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

// Columns pulled out of each snapshot for fast queries and charts
function row(s, source) {
  const c = s.clusters || {}, br = s.bearRisk || {}, i = s.inputs || {};
  return {
    ts: s.ts, et_date: etDate(s.ts), source, valid: s.valid === false ? 0 : 1,
    score: s.score ?? null, label: s.label ?? null, buy_gate: s.buyGate ? 1 : 0, regime: s.regime ?? null,
    cl_a: c.A ?? null, cl_b: c.B ?? null, cl_c: c.C ?? null, cl_d: c.D ?? null, cl_e: c.E ?? null,
    bear_regime: br.regime ?? null, bear_warnings: br.warnings ?? null, bear_stage: br.stage ?? null,
    spy: i.spy ?? null, vix: i.vix ?? null, json: JSON.stringify(s),
  };
}
const COLS = ['ts', 'et_date', 'source', 'valid', 'score', 'label', 'buy_gate', 'regime', 'cl_a', 'cl_b', 'cl_c', 'cl_d', 'cl_e',
  'bear_regime', 'bear_warnings', 'bear_stage', 'spy', 'vix', 'json'];
const SUMMARY = COLS.filter(c => c !== 'json');

async function openSqlite(file, log) {
  // node:sqlite prints an ExperimentalWarning on some Node versions; it's expected, so keep the console clean
  const emit = process.emitWarning;
  process.emitWarning = (w, ...a) => (String(w && w.message || w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, et_date TEXT NOT NULL, source TEXT NOT NULL, valid INTEGER NOT NULL,
      score REAL, label TEXT, buy_gate INTEGER, regime TEXT, cl_a REAL, cl_b REAL, cl_c REAL, cl_d REAL, cl_e REAL,
      bear_regime TEXT, bear_warnings INTEGER, bear_stage INTEGER, spy REAL, vix REAL, json TEXT);
    CREATE INDEX IF NOT EXISTS ratings_ts ON ratings(ts);
    CREATE INDEX IF NOT EXISTS ratings_day ON ratings(et_date, valid);`);
  const ins = db.prepare(`INSERT INTO ratings (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})`);
  const hasDay = db.prepare('SELECT 1 FROM ratings WHERE et_date = ? AND valid = 1 LIMIT 1');
  let lastPrune = '';
  return {
    kind: 'sqlite', file,
    insert(snap, source = 'engine') {
      const r = row(snap, source); ins.run(...COLS.map(c => r[c]));
      const today = etDate(new Date().toISOString());
      if (today !== lastPrune) {          // once a day: drop full JSON older than 30 days
        lastPrune = today;
        const cut = new Date(Date.now() - FULL_JSON_DAYS * 864e5).toISOString();
        db.prepare('UPDATE ratings SET json = NULL WHERE ts < ? AND json IS NOT NULL').run(cut);
      }
    },
    hasValidDay: d => !!hasDay.get(d),
    daily(fromDate) {
      return db.prepare(`SELECT ${SUMMARY.join(',')} FROM ratings WHERE id IN
        (SELECT MAX(id) FROM ratings WHERE valid = 1 AND et_date >= ? GROUP BY et_date) ORDER BY et_date`).all(fromDate);
    },
    range(fromIso, limit) {
      return db.prepare(`SELECT ${SUMMARY.join(',')} FROM ratings WHERE ts >= ? ORDER BY ts DESC LIMIT ?`).all(fromIso, limit).reverse();
    },
    snapshot(id) { const r = db.prepare('SELECT json FROM ratings WHERE id = ?').get(id); return r && r.json ? JSON.parse(r.json) : null; },
    // Full snapshot (every input and signal reading) for each day's last valid rating — kept for the last 30 days
    dailyFull(fromDate) {
      return db.prepare(`SELECT et_date, json FROM ratings WHERE id IN
        (SELECT MAX(id) FROM ratings WHERE valid = 1 AND json IS NOT NULL AND et_date >= ? GROUP BY et_date) ORDER BY et_date`).all(fromDate)
        .map(r => ({ date: r.et_date, snapshot: JSON.parse(r.json) }));
    },
    stats() {
      const r = db.prepare("SELECT COUNT(*) n, SUM(valid) v, MIN(ts) first, MAX(ts) last, COUNT(DISTINCT et_date) days FROM ratings").get();
      let size = 0; try { size = fs.statSync(file).size; } catch {}
      return { rows: r.n, validRows: r.v || 0, days: r.days, first: r.first, last: r.last, bytes: size };
    },
    close() { try { db.close(); } catch {} },
  };
}

// Fallback: JSON lines (summary columns only), read fully on query — fine for years of daily use
function openJsonl(file, log) {
  const read = () => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  return {
    kind: 'jsonl', file,
    insert(snap, source = 'engine') { const r = row(snap, source); delete r.json; fs.appendFileSync(file, JSON.stringify(r) + '\n'); },
    hasValidDay: d => read().some(r => r.et_date === d && r.valid),
    daily(fromDate) { const by = new Map(); for (const r of read()) if (r.valid && r.et_date >= fromDate) by.set(r.et_date, r); return [...by.values()].sort((a, b) => a.et_date.localeCompare(b.et_date)); },
    range(fromIso, limit) { return read().filter(r => r.ts >= fromIso).slice(-limit); },
    snapshot() { return null; },
    dailyFull() { return []; },
    stats() { const a = read(); return { rows: a.length, validRows: a.filter(r => r.valid).length, days: new Set(a.map(r => r.et_date)).size, first: a[0]?.ts ?? null, last: a.at(-1)?.ts ?? null, bytes: (() => { try { return fs.statSync(file).size; } catch { return 0; } })() }; },
    close() {},
  };
}

export async function openHistory(dataDir, log) {
  try {
    const h = await openSqlite(path.join(dataDir, 'history.db'), log);
    log('history', `SQLite store ready: ${h.stats().rows} ratings`);
    return h;
  } catch (e) {
    log('history', 'SQLite unavailable (' + e.message + ') — using data/history.jsonl');
    return openJsonl(path.join(dataDir, 'history.jsonl'), log);
  }
}

// Daily rows → CSV for your own analysis (Excel, Sheets, Python)
export function toCsv(rows) {
  const cols = ['et_date', 'ts', 'source', 'score', 'label', 'buy_gate', 'regime', 'cl_a', 'cl_b', 'cl_c', 'cl_d', 'cl_e', 'bear_regime', 'bear_warnings', 'bear_stage', 'spy', 'vix'];
  const esc = v => v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') + '\n';
}
