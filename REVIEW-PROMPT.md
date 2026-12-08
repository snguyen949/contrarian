# Review request — BTF contrarian dashboard

Paste everything below the line into the reviewing AI, with the project folder attached.

---

You are reviewing a personal, locally-run market dashboard that tells its owner when to buy US stock-market
pullbacks at moments of extreme fear, and when not to (bear-market traps). Act as a skeptical quant reviewer and a
senior software engineer at the same time.

**Read first, in this order**
1. `PROJECT-BRIEF.md` (project root): purpose, the exact scoring model, architecture, test method, the past-lows
   analysis (section 9), known limitations and ideas.
2. `btf-data-export-YYYY-MM-DD.json` (project root, newest date): the owner's real ratings and full readings.
   The brief's opening note explains every field.
3. Code: `index.html` (UI and all scoring logic; the `signals` array, `computeClusterMax`, `buyGateOpen`,
   `recalcScore`, `computeBearRisk`, `computeMarketStructure`), and `server/` (`app.js` relay/cache/API,
   `engine.js` headless scoring, `history.js`, `breadth.js`, `server.js` launcher and click-to-install updater).

**Ground rules**
- Do not invent market data or results. If a conclusion needs data you don't have, say what data, where to get
  it (free sources preferred), and how you'd test it.
- Separate what you verified in the code or data from what you believe.
- Point to code by function name and file.
- Keep the owner's constraints: fully local, no API keys or data stored online, Windows PC on 24/7, Node 22 with
  no dependencies, plain-English UI.

## Part 1 — Questions to evaluate

### A. Is the decision model sound?
1. Five weighted clusters (fear 0.17, volatility 0.30, flows 0.21, credit 0.17, exhaustion 0.15), the
   max-per-cluster rule (top-two average for exhaustion), and a buy gate of A + B + (C or D or E). Is this
   structure reasonable, or would a smaller core of 4–6 signals do as well with less overfitting risk?
2. On top of the clusters, bonuses can add up to +6.5 points: AI headline boost, triple confluence, geopolitical
   catalyst, bottom-state machine, velocity, plus the M2 and follow-through multipliers. Do they double-count
   information the clusters already hold? Should they be capped, folded into clusters, or removed?
3. Regime-specific buy thresholds (credit crisis 8, mechanical flush 4, geopolitical 5, default 7). Are the regime
   classification and thresholds justified, or are they a hidden source of curve-fitting?
4. Adaptive cluster weights switch on after only 3 resolved outcomes. Is that sample far too small? What should the
   minimum and method be (e.g. shrinkage toward the base weights)?

### B. Signal calibration (use brief section 9)
5. Daily RSI ≤ 25 hit only 4 of 14 major lows. Test ≤ 30 (9 of 14) and check how often each level fires on
   non-low days.
6. SPY volume ≥ 2× its 20-day average hit 5 of 13 lows. Slow crashes inflate the average. Compare a 50-day
   average, a 1-year percentile, or "highest volume in 3 months".
7. High-yield spread ≥ 5% missed lows that started from tight spreads (2018, 2024, 2025, 2026). Evaluate a change
   rule (e.g. +1.5 points in 3 months, or a z-score) alongside the level.
8. VIX above VIX3M fired at 10 of 11 lows since 2006. Should it carry more weight, or even be a gate condition?
   How often does it fire outside lows?
9. CNN Fear & Greed values before about 2011 are estimates in the dashboard's crisis table, not published data. How
   much does that weaken the "13 of 14" result, and is there a better proxy?

### C. False positives and bear-market traps (the biggest open question)
10. The past-lows analysis only looks at lows, which is hindsight. Design and, where the data allows, run a
    false-positive study: on how many non-low days would the gate have opened, and what were forward 1-, 3- and
    12-month returns and maximum drawdowns after those signals? Key cases: Oct–Nov 2008, 2001–02, Jan–Jun 2022.
11. Is the bear-market risk gauge (5 warnings: falling 200-day average, curve inversion, Sahm rule, junk spreads
    +1 point, Fed hiking or panic-cutting) plus staged buying in thirds the right defence? Does it actually avoid
    2000–02 and 2008 while still catching 2020 and 2025? What are the costs?
12. 9/11 (Sep 2001) lit almost everything and was still −14% a year later. What signal would have separated it
    from the true Oct 2002 low?

### D. Blind spots
13. Shallow-fear pullbacks: Mar 2026 (Iran, about −9%, fear never extreme) and Aug 2024 (yen unwind) recovered
    fast while the score said WAIT. Should a separate, smaller "structure" signal exist (e.g. price holding a former
    all-time high, plus VIX fading and VIX above VIX3M) without making the model fire on every dip?
14. The dashboard only says when to buy. There are no exit, stop or take-profit rules, and position sizing is
    basic. What minimal, evidence-based exit and risk rules would complete it?
15. Indicators with no long free history (put/call, NAAIM, money-market flows, StockTwits, Polymarket, crypto Fear
    & Greed, breadth) can't be backtested. Keep, down-weight, or drop?

### E. Data quality and missing data
16. A missing input currently scores 0, the same as "not fearful". When a source is blocked (AAII, NAAIM and CNN
    sometimes are), the score is silently biased low. Should cluster scores be computed over available inputs
    only, with a confidence or coverage figure shown next to the score?
17. Stale data: the server serves the last good copy for up to 7 days when a source fails. Is that too long for
    fast signals (VIX, prices) and fine for slow ones (AAII weekly, FRED monthly)? Propose per-source freshness
    limits.
18. Scraped sources break when sites change. Suggest sturdier free alternatives for each.

### F. Backtesting method
19. Propose a realistic partial backtest from free daily data (S&P 500, VIX, VIX3M, SPY volume, FRED series):
    point-in-time values only, no look-ahead (FRED data revisions, publication lags), walk-forward
    out-of-sample testing, and honest handling of only about 15 major lows.
20. Which statistics should decide signal changes, given so few events (e.g. hit rate, false-positive rate,
    forward return distributions, maximum adverse excursion)?

### G. Engineering and safety
21. `index.html` is about 13,000 lines in one file, and the headless engine runs that same script in a Node vm, so
    browser and server must give identical scores. Propose a refactor (e.g. extract the scoring into a shared module
    used by both) that keeps this parity, with a migration plan and tests.
22. Test strategy: today there are syntax checks, a load harness, Playwright runs with simulated data, and a
    browser-vs-engine parity check. What's missing (unit tests for each signal, golden snapshots, data-contract
    tests)?
23. The server checks GitHub `main` every 15 minutes and installs only when the owner clicks Install (exactly the
    version shown). Assess the remaining risk (e.g. a compromised account) and propose simple mitigations
    (e.g. signed tags, a separate release branch).
24. Security of the local relay (allowlisted hosts, keys added server-side, localhost only, keys scrubbed from
    logs and exports). Anything missing?

### H. Usability
25. Is the redesigned UI (Today gauge, five parts with tap-to-explain, Past Pullbacks replay, 4 tabs) clear for a
    non-quant? What is still noise?
26. The YTD score chart plots a score rebuilt from only 4–5 inputs, not the real rating, and the owner finds it hard
    to read. Recommend a replacement.

## Part 2 — Solutions already proposed (rate each)

For each: does it solve the problem, what evidence supports it, risks, effort (S/M/L), and priority.

1. Loosen daily RSI to ≤ 30; compare volume with a 50-day average; add a junk-spread change rule; give VIX above
   VIX3M more weight (only after the false-positive study in C10).
2. Compute cluster scores over available inputs and show data coverage or confidence next to the score.
3. Cap or merge the bonus terms so the five clusters drive the score.
4. A "Which signals fired at each low" matrix in the Past Pullbacks tab (brief section 9).
5. Replace the YTD chart with SPY plus the real rating as a coloured strip, or SPY plus five "part" stripes over
   time.
6. Push alerts to the owner's phone from the local server (e.g. ntfy) on rating changes, gate open/close, parts
   turning on/off, and support breaks.
7. Phone access through Tailscale (private, no public exposure).
8. A partial backtest of the rating on reconstructable inputs, clearly labelled.
9. A two-rule VIX strategy the owner shared as an extra confirmation layer.
10. A small MCP/AI connector over the local API so an assistant can explain the live rating.
11. Merge the three overlapping bottom checklists (Five Signs, Bottom Confirmation Engine, Coulling checklist).
12. Extract the scoring into a shared module with unit tests while keeping browser–engine parity.

## Part 3 — What to deliver
1. **Top 5 findings**, most important first: what's wrong or weak, evidence, and the fix.
2. **Answers to sections A–H**, short and specific, with code references.
3. **Ratings of the proposed solutions** in Part 2 as a table, plus any better alternatives.
4. **A test plan** for C10 (false positives) and F19 (partial backtest) that the owner's developer can implement:
   data sources, method, metrics.
5. **What not to change**: parts of the design that are already sound.
6. **Open questions** for the owner.

## Known limitations (summary — details in PROJECT-BRIEF.md section 10)
- Weights, thresholds and bonuses were set by judgement and checked on only about 15 events. There is no full
  backtest and no false-positive study yet.
- Missing data scores as "not fearful", so the score is biased low when sources fail.
- Many sentiment inputs have no long free history.
- Fear & Greed readings before about 2011 are estimates.
- Bonuses can add up to +6.5 points, and their interaction is untested.
- Recorded rating history is short: it only covers the time since the owner's server started.
- Shallow-fear pullbacks (2024, 2026) are a blind spot. There are no exit or stop rules.
- Scraped sources are fragile. Stale copies can be served for up to 7 days.
- The YTD chart's score is a partial reconstruction, not the real rating.
- Three bottom checklists overlap. Historical crisis-table scores are hand estimates.
- Engineering: one ~13,000-line file; scoring is tested by parity and harness, not unit tests; updates come from
  GitHub `main` (installed on click).
