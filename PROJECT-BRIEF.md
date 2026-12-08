# BTF ("Buy The Fear") Contrarian Dashboard — Project Brief

Written 2026-12-02 for an outside reviewer (human or AI) who has the project folder but none of the
conversation history. It explains what the dashboard is for, how it decides, how it is built, what has been
verified, what is known to be weak, and the open ideas. Plain text / Markdown.

> Note: `CODEBASE_SUMMARY.md` in this folder is an **old** snapshot (written when `index.html` was ~5,200 lines
> and the cluster weights were different). Treat this brief as current. `buy.html` and `buy-lite.html` are older
> standalone page variants that are no longer maintained; the live dashboard is `index.html`.

---

> **Where the data is**: the owner's own data is in a file in the **same folder as this brief** (the project
> root), named `btf-data-export-YYYY-MM-DD.json` (the date is the export day; if there are several, use the newest).
> Open it alongside this brief. It was made with History & Tools › Tools › "Download data for review"
> (`http://localhost:8787/api/export`). It holds no API keys. Contents:
> - `about` — one-line description of the file.
> - `exportedAt`, `version` — when it was made and the server version.
> - `keysConfigured` — which optional data sources have keys (true/false only).
> - `latest` — the most recent full reading: `score` (0–10), `label` (verdict), `buyGate`, `regime`, `clusters`
>   (A–E, 0–1 each; see section 4.1), `bonuses` (each term of the formula in section 4.3), `bearRisk`
>   (section 4.4), `checklist` (five signs of a bottom), `inputs` (raw market values, e.g. `vix`, `cnnFG`,
>   `hySpread`, `spyPctFromATH`), and `signals` (all 25 indicators: `id`, `cluster`, `score`, `reading`).
>   Signal ids match the table in section 4.1 (e.g. `vixTermStructure` = VIX/VIX3M, `spyRsiDepth` = daily RSI).
> - `dailyRatings` — one row per US trading day since the owner's server started recording: date, score, label,
>   buy gate, regime, the five cluster values `cl_a`…`cl_e`, bear-risk regime/warnings/stage, SPY and VIX.
> - `dailySnapshots` — the full `latest`-style reading for each of the last 30 days (`date` + `snapshot`).
> - `historyStats` — how many ratings are stored and the date range they cover.
> - `breadth` — S&P 500 breadth computed from all constituents (section 6).
> - `sources` — health of each data provider (last success/failure, whether a cached copy was served).
> The recorded history only starts when the owner's local server was first run (see `historyStats`), so it is short;
> the long-run evidence is in section 9 and in the dashboard's Past Pullbacks tab, which download market history.

## 1. Purpose in one paragraph

A personal decision tool for one investor who buys US stock-market pullbacks (SPY, and by extension
QQQ/IWM/ES/NQ futures) when **fear is extreme**: the contrarian idea that the best long entries come when
investors are most scared, volatility is spiking, forced selling has happened and selling is exhausted. The
dashboard turns ~25 market indicators into one **0–10 "contrarian buy score"**, a plain-English verdict
(WAIT / GET READY / BUY / BUY ⅓ STARTER), and a **bear-market risk** check so the owner does not "buy the dip"
into a multi-year bear market (2000–02, 2007–09, 2022-style). It also keeps a library of every major pullback
low since 1987 so today can be compared with history. It is not a trading bot: it places no orders.

## 2. The owner's goals and constraints (these shape every design choice)

- **Time the bottom of pullbacks**, not chase tops. Wants confirmation that a low is real before buying, and
  wants to avoid "bear-market rally" traps.
- **Likes historical reference data** — comparing the current pullback with past lows is a core use.
- **Wants it simple to read**: many metrics were jargon to the owner; a redesign (Dec 2026) added plain-English
  names and an explanation popover for every metric.
- **Fully local / private**: runs on the owner's Windows PC, on 24/7. API keys and data must never be stored
  online — keys live only in a `.env` file on the PC (git-ignored), history in `data/` (git-ignored). GitHub holds
  code only. A GitHub copy of the page also runs browser-only as a demo for friends (no keys, public proxies).
- Prefers being told the plan before large changes; wants old reference panels kept rather than deleted.

## 3. How it is used day to day

Open `http://localhost:8787` (served by the local Node server). The **Today** tab answers "should I be buying?"
in about 30 seconds; **Past Pullbacks** answers "how does this compare with real past bottoms?". The server
also rates the market by itself every 5 minutes in market hours (hourly otherwise) with no browser open and stores
every rating, so there is a continuous history.

## 4. The decision model (the core logic)

### 4.1 Five "parts" (clusters) of a bottom
Each indicator scores 0–1 (partial credit tiers below the full threshold). Indicators are grouped into five clusters.
Clusters A–D take the **max** of their members; cluster E takes the **average of its top two** members
(one oversold reading alone is not enough).

| Cluster | Plain name | Weight | Members (full-credit threshold) |
|---|---|---|---|
| A | Investor fear | 0.17 | CNN Fear & Greed ≤ 14 · Crypto Fear & Greed ≤ 15 · AAII bears ≥ 50% · StockTwits bears ≥ 55% · Polymarket recession odds ≥ 50% |
| B | Market panic (volatility) | 0.30 | VIX/VIX3M > 1.0 (backwardation) · VIX ≥ 35 · Cboe SKEW < 120 |
| C | Forced selling / positioning | 0.21 | SPY volume ≥ 2× 20-day avg · Put/Call ≥ 1.2 · NAAIM exposure ≤ 40 · Money-market assets +8% in 13 weeks · ≤ 30% of S&P 500 stocks above 200-day avg |
| D | Credit & economic stress | 0.17 | Chicago Fed NFCI > 0 · High-yield spread ≥ 500 bp · Investment-grade spread ≥ 150 bp · 10Y–2Y ≤ −0.5% · SPY ≥ 10% below ATH |
| E | Selling exhaustion | 0.15 | SPY ≥ 8% below 200-day (deepest of last 10 sessions) · Daily RSI(14) ≤ 25 (10-session low) · Weekly RSI(14) ≤ 33 (3-week low) · VIX down 30% from a ≥ 28 peak · Capitulation volume day (≥ 2× volume + confirmations) |

Weights become **adaptive** once ≥ 3 resolved signal outcomes (D+10) exist in the in-browser scorecard.

### 4.2 Buy gate
`A > 0.5 AND B > 0.5 AND (C > 0.5 OR D > 0.5 OR E > 0.5)`. Without the gate open the dashboard will not say BUY
regardless of score.

### 4.3 Score formula
```
raw   = Σ cluster_value × weight                     (0–1)
score = min(10, (raw×10 × M2mult + aiBoost + tripleConfluence + geoCatalyst) × followThroughMult
                + velocityBoost + bottomStateBonus)
```
- **M2mult** (money-supply growth, FRED): YoY > 8% → ×1.25; 4–8% → ×1.0; 0–4% → ×0.80; negative → ×0.55.
- **aiBoost**: +0.5 / +1.0 when Groq (LLM) classifies > 40% / > 60% of headlines as contrarian-bullish fear.
- **tripleConfluence**: up to +2.0 when several instruments (SPY, QQQ, IWM, ES, NQ) are simultaneously at
  structural support, oversold, and on heavy volume.
- **geoCatalyst**: up to +1.0 when prediction-market ceasefire odds are high while SPY is ≥ 8% off its high
  (only when a relevant open market exists).
- **followThroughMult**: quality of the bounce after a low (follow-through day grading).
- **velocityBoost**: +0.5 when the daily score history shows a rollover from a peak.
- **bottomStateBonus**: a state machine SCANNING → POTENTIAL → CONFIRMING → CONFIRMED adds +1.0 (confirming 3+
  days) or +2.0 (confirmed).
- **Regime-adjusted buy threshold**: CREDIT_CRISIS 8 · MECHANICAL_FLUSH 4 · GEOPOLITICAL 5 · FUNDAMENTAL_BEAR 7 ·
  default 7. "Approaching" = 70% of threshold, "early" = 43%.

### 4.4 Bear-market risk (trap avoidance)
Five warnings: (1) 200-day average falling, (2) yield curve (10Y–3M) inverted in the last 24 months, (3) Sahm-rule
unemployment rise ≥ 0.3, (4) junk spreads +1 pt in 3 months, (5) Fed hiking or panic-cutting (> 0.5 pt).
3+ warnings = high regime → buys are **staged in thirds**: ⅓ at the signal, ⅓ when credit heals (HY spread ≥ 15%
off its peak), ⅓ when the trend repairs. Verdict becomes "BUY ⅓ STARTER — BEAR-MARKET RISK". Evidence used: a
study of 39 follow-through days 1991–2025 (bounces in high-risk regimes failed far more often).

### 4.5 Market structure ("former ATH becomes support")
From SPY daily history the page derives: current ATH, the **former ATH** (latest earlier peak that was followed by
an ≥ 8% decline and later exceeded), the low between them, 50/200-day averages, and the low since the ATH. The thesis:
pullbacks tend to find support at the former ATH. Verified history: pre-COVID ATH $339 → Oct 2022 low $348; Jan 2022
ATH $480 → Apr 2025 low $481.80; Feb 2025 ATH $613 → Mar 2026 low $629; Jan 2026 ATH $697.84 → Nov 20 2026 low
$686.75 (holding, −1.6%). Exception: the Jul 2024 ATH ($565) broke in Apr 2025. The same structure is computed for
QQQ, IWM, ES and NQ from their own 2-year history.

## 5. Current market context (as of 2026-12-02)
SPY ≈ $739, all-time high $781.62 (Oct 6 2026), ≈ 5.4% below it; VIX ≈ 19. Recent low Nov 20 2026 ($686.75)
held at the Jan 2026 former ATH. Dashboard verdict at the time: WAIT (no extreme fear; investor fear and market
panic not lit). Bear-market risk: low (about 2 of 5 warnings in recent readings).

## 6. Architecture

```
index.html (≈13k lines, one file: UI + all scoring logic, runs in a browser)
server/server.js   launcher: runs app.js as a child, restarts it on crash, checks GitHub every 15 min and installs
                   an update only when the owner clicks Install in the dashboard (exactly the version shown)
server/app.js      HTTP server (Node 22+, zero dependencies) on 127.0.0.1:8787
  /api/relay       allow-listed proxy to data providers; injects API keys from .env (browser only sees "FROM_ENV")
  /api/groq        server-side LLM call for headline classification
  per-host TTL cache in data/cache, serves last good copy up to 7 days when a source is down
  /api/sources /api/health /api/latest /api/engine/run /api/history(.csv) /api/history/import /api/breadth(/run)
  /api/export      one JSON file of ratings, full readings, breadth and source health (keys scrubbed)
server/engine.js   headless engine: runs index.html's own script in a Node vm with a stub DOM → identical score
                   to the browser, on a schedule; writes data/latest.json and every snapshot to history
server/history.js  SQLite (node:sqlite) rating history in data/history.db (JSON-lines fallback); daily = last
                   valid reading per US-Eastern date; CSV export
server/breadth.js  breadth from all ~503 S&P 500 stocks (list from Wikipedia, bars from Yahoo): % above
                   20/50/200-day, new highs/lows, advance/decline, McClellan, Zweig breadth thrust, 90% days,
                   equal-weight vs SPY, sectors; scheduled 10:30 / 13:30 / 16:35 ET
scripts/*.ps1      Windows autostart (scheduled task at boot), restart, uninstall
start-dashboard.bat  manual start; SETUP-WINDOWS.md install guide; GUIDE.md user guide
.env (local only)  API keys and settings — never committed
data/ (local only) history.db, latest.json, engine-state.json, caches, server.log, update.json
```
**Data sources**: Yahoo Finance (prices, volume, VIX, VIX3M, SKEW, futures, daily history), Cboe, FRED (keyless
CSV: HY/IG spreads, yield curves, unemployment, Fed funds, M2, NFCI, money-market assets), CNN Fear & Greed,
alternative.me crypto F&G, CoinGecko, AAII, NAAIM, StockTwits, Polymarket, Google News/Reddit RSS, optional keyed
APIs (Alpha Vantage, Finnhub, NewsAPI, Twelve Data, Marketaux, Groq). Sources that block automated requests
(AAII, NAAIM, CNN at times) degrade gracefully (shown as missing, never invented).

**Rule enforced across the code**: no fabricated numbers. When a live value is missing the UI shows "—"; historical
facts that cannot be computed (e.g. old crisis dates, F&G readings) are stored as data with sources where possible.

## 7. User interface (after the Dec 2026 redesign)
Four tabs, each with section pills:
1. **Today** — *Summary*: 0–10 gauge with WAIT/GET READY/BUY zones, verdict sentence ("SPY is 5.4% below its high.
   Lit so far: … Still needed for a buy: …"), live SPY/VIX tiles, the five parts as tappable bars (tap → plain
   explanation + every indicator's reading and buy level), a feed of real changes (rating, gate, parts on/off, VIX
   crossing 20/25/30/35, SPY crossing key levels, bear warnings), bear-market risk, a price-level ladder, and what
   changed since the previous trading day. **Live / Classic switch** (motion + feed vs still view), remembered per
   browser. *Every signal*: the full indicator table, refresh controls, data-source status, breadth, capitulation
   timer, five signs of a bottom, position sizer.
2. **Past Pullbacks** — one table of 15 major lows (1987–2026) plus "Now": peak-to-trough drop, VIX peak, Fear &
   Greed, AAII bears, 3- and 12-month returns, time back to the old high (computed from S&P 500 daily history since
   1985, downloaded once a day). Click a row → a **day-by-day replay** (S&P line + VIX bars, five signal cards
   that light up at their buy levels, compared with today) and the event's story (cause, resolution, Fed, jobs, oil).
   "Fear vs past crises" holds the sentiment comparisons. "More reference" holds the older studies (past-lows study
   since 1990, follow-through-day study, Coulling volume checklist, headlines at the bottom, backtest, pattern DB,
   crisis deep dive).
3. **Levels & Plan** — ATH-retest chart and evidence, scenarios (recovery / retest / breakdown), key levels and
   accumulation plan, event cycles (war and tariff playbooks detected from headlines; "Dormant" when quiet).
4. **History & Tools** — rating history (from the server's SQLite), YTD chart, alerts, scenario simulator, export.
Every metric has an ⓘ popover: what it is, why it matters at bottoms, what reading counts toward a buy.

## 8. Verification done (how changes are tested)
- Syntax check of every `<script>` block; a Node harness loads the full main script with a stub DOM.
- Playwright runs against the local server with simulated upstream data (real S&P/VIX/FRED history saved from
  TradingView): every tab, no page errors, phone width (390 px) without horizontal scroll.
- **Parity**: browser score vs headless-engine score must match exactly (last check: 3.013 both, all 25 signals
  identical).
- Updater tested against a fake GitHub remote: offers but never installs on its own, installs exactly the version shown
  on click, restarts on server changes, refuses when files were edited locally; the Install endpoint rejects other
  websites, disguised Host headers (DNS rebinding) and non-JSON requests.

## 9. Findings: did the metrics align at past lows? (analysis done 2026-12-02)
Method: real daily data (S&P 500, SPY volume, VIX, VIX3M, ICE BofA HY spread) from TradingView; for each low, the
most extreme reading within ±5 sessions (VIX "fear fading": within 10 sessions after). Binary "at buy level" check.
✓ = at buy level; n/a = no data (VIX3M starts 2006; markets closed after 9/11).

| Low | F&G≤14* | AAII≥50 | VIX≥35 | VIX>VIX3M | SPY vol≥2× | HY≥5% | Drop≥10% | RSI≤25 | wRSI≤33 | ≥8% <200d | VIX fading | Gate | 12-mo |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Oct 1998 LTCM | ✓ | | ✓ | n/a | | ✓ | ✓ | | | ✓ | ✓ | open | +39% |
| Sep 2001 9/11 | ✓ | ✓ | ✓ | n/a | n/a | ✓ | ✓ | ✓ | ✓ | ✓ | | open | −14% |
| Oct 2002 dot-com | ✓ | ✓ | ✓ | n/a | | ✓ | ✓ | | ✓ | ✓ | | open | +34% |
| Mar 2009 GFC | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ | | open | +69% |
| Jul 2010 | ✓ | | (34.9) | (0.99) | | ✓ | ✓ | | | ✓ | | closed | +31% |
| Oct 2011 EU debt | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ | | | ✓ | ✓ | open | +32% |
| Aug 2015 China | ✓ | | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | open | +16% |
| Feb 2018 Volmageddon | ✓ | | ✓ | ✓ | ✓ | | ✓ | | | | ✓ | open | +5% |
| Dec 2018 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | open | +37% |
| Mar 2020 COVID | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ | ✓ | open | +75% |
| Oct 2022 inflation | ✓ | ✓ | | ✓ | | ✓ | ✓ | | | ✓ | | open | +21% |
| Aug 2024 yen | ✓ | | ✓ | ✓ | ✓ | | | | | | ✓ | open | +22% |
| Apr 2025 tariffs | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ | ✓ | ✓ | ✓ | open | +37% |
| Mar 2026 Iran | | | | ✓ | | | | | | | ✓ | closed | — |

Hit rates: F&G 13/14*, drop≥10% 12/14, VIX≥35 11/14, ≥8% below 200-day 11/14, VIX>VIX3M **10/11**, HY≥5% 10/14,
VIX fading 9/14, AAII 8/14, weekly RSI 7/14, SPY volume ≥2× 5/13, daily RSI≤25 **4/14**.
(*F&G values before ~2011 come from the dashboard's crisis table, not published CNN readings.)

Conclusions:
- No low had every metric firing; the **gate design works** (open at 12/14) because it needs a few parts, not all.
- Most reliable at lows: Fear & Greed, drawdown, VIX ≥ 35, distance below the 200-day, and especially VIX above VIX3M.
- Weak/miscalibrated: daily RSI ≤ 25 is too strict (≤ 30 would catch 9/14); volume vs a 20-day average misses slow
  crashes (2008, 2020, 2022) because the average is already inflated; HY ≥ 5% misses lows that start from tight
  spreads (2018, 2024, 2025, 2026) — a *change* rule (e.g. +1.5 pt) would catch them.
- Misses: Jul 2010 by a hair (VIX 34.9); **Mar 2026 Iran** is the blind spot — a shallow geopolitical dip where
  fear never got extreme, yet the low held and SPY recovered to a new high within ~2.5 weeks.
- 9/11 lit nearly everything and was still −14% a year later (retested in 2002) — the case the bear-market staging
  exists for.
- Not yet measured: **false positives** (how often the gate opens when it is *not* the low, e.g. Oct–Nov 2008).
  Untested for lack of free history: put/call, NAAIM, money-market flows, breadth, NFCI, crypto F&G (2018+).

## 10. Known limitations and open issues
- The YTD "Contrarian Buy Score" chart on History & Tools plots a score **rebuilt from only the 4–5 inputs with daily
  history**, not the real rating; it is noisy and the owner finds it hard to read. Proposed replacements: SPY line
  with the real rating as a coloured bar strip below, or SPY with five stacked "part" stripes (quiet/building/lit).
- Cluster weights, thresholds and bonuses were set by judgement and refined on a handful of events; there is no
  full out-of-sample backtest of the whole score (most sentiment inputs lack long free history).
- Several bonuses (AI headline boost, geopolitical catalyst, bottom state machine, triple confluence, velocity) can add up
  to +6.5 points on top of the clusters; their interaction has not been stress-tested.
- Three overlapping bottom checklists exist (Five Signs, Bottom Confirmation Engine, Coulling checklist); could be
  merged into one.
- Scraped sources (AAII, NAAIM, CNN) break when sites change; the server serves the last good copy for up to 7 days.
- The Kobeissi war/tariff "playbooks" are qualitative 10/13-step narratives matched by headline keywords.
- `index.html` is one ~13k-line file; maintainability would benefit from splitting scoring logic into modules
  (the headless engine depends on running the page's script as-is, so any split must keep browser/engine parity).
- Backtest table "Score" column for historical crises holds hand estimates (labelled as such), not computed scores.

## 11. Ideas not yet built (owner has seen these)
1. Push alerts to phone (server-side, e.g. ntfy) on rating changes, gate open, part on/off, support break.
2. Phone access to the local dashboard via Tailscale (no public exposure).
3. Recalibrate signals per section 9 (RSI ≤ 30, volume vs 50-day, HY change rule, more weight on VIX/VIX3M) —
   only after a false-positive study on non-low days.
4. A real backtest of the full rating on reconstructable inputs (clearly labelled as partial).
5. A two-rule VIX strategy the owner shared earlier (integration was discussed, not built) as an extra confirmation.
6. A small MCP/AI connector over the local endpoints so an AI assistant can answer "what's the rating and why?"
   from live data.
7. "Which signals fired at each low" matrix (section 9) as a panel in Past Pullbacks.
8. A clearer replacement for the YTD chart (section 10).

## 12. Questions worth asking an outside reviewer
- Is the cluster/gate structure sound, or would a simpler model (e.g. 4–5 core signals) do as well?
- How should false positives be measured and penalised given limited sentiment history?
- Are the bonus terms double-counting the same information as the clusters?
- How to handle "shallow fear" pullbacks (Mar 2026 type) without making the model trigger on every dip?
- Is the bear-market staging (thirds) the right way to handle 2000–02 / 2008 / 2022-type declines?
