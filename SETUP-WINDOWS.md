# Running the BTF dashboard locally on Windows

The dashboard runs on your own PC. A small Node.js server serves the page at
**http://localhost:8787** and fetches market data for it. Your API keys and data stay on this
computer. The copy on GitHub keeps working on its own as a demo for friends.

## 1. Install Node.js and Git (one time)

Open **PowerShell** and run:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close PowerShell, open a new one, and check:

```powershell
node -v     # needs v22 or newer (the current LTS is fine)
git --version
```

## 2. Get the dashboard

```powershell
cd $HOME
git clone https://github.com/snguyen949/contrarian.git
cd contrarian
copy .env.example .env
```

`.env` holds your settings and (from phase 2) your API keys. It's in `.gitignore`, so it is never
uploaded. Nothing in it is required yet.

## 3. Start it

Double-click **`start-dashboard.bat`**. A window opens with the server log and your browser opens
http://localhost:8787. A green **● Local** badge in the bottom-right corner means the page is
getting its data through your server instead of public proxies.

Keep that window open while you use it, or set up autostart (step 5).

## 4. Check the data sources

```powershell
cd $HOME\contrarian
node server\server.js --check
```

This tries each data source once and prints OK or FAIL. Sites like AAII or NAAIM sometimes block
automated requests or change their pages; the dashboard flags those inputs instead of breaking.

## 4b. Add your API keys (optional)

Open `.env` in Notepad (`notepad .env` from the dashboard folder) and paste keys after the `=`,
no quotes, for example `GROQ_API_KEY=gsk_...`. Save, then restart the server (close and reopen
`start-dashboard.bat`, or run `scripts\restart.ps1` if autostart is installed).

- The server adds the keys to requests; the browser never sees them. Key fields that are covered by
  `.env` show *stored in .env on this PC* and are locked, and any copy saved in the browser is erased.
- **FRED needs no key** — the server uses FRED's free CSV files.
- **Groq** powers the AI headline score. If Groq retires the model, set `GROQ_MODEL=` to a current
  one from console.groq.com/docs/models.
- `node server\server.js --check` lists which keys are set (never their values).

The **Data sources** line under the refresh button shows each source as live, *using last good copy*
(the source failed, so the server served its last successful response — kept up to a week), or down.

## 4c. The server engine (runs 24/7)

The server rates the market by itself every 5 minutes during market hours (hourly otherwise), even
with no browser open. It runs the dashboard's own code, so it computes the same rating the page does.
Under the score you'll see *Server engine (24/7): 4.3 · 2 min ago*. Its state lives in
`data\engine-state.json` and its latest rating in `data\latest.json`. Set `ENGINE=off` in `.env` to disable it.

## 4d. Rating history

Every engine rating is saved in `data\history.db` (SQLite, built into Node). The **History** tab
shows the daily rating (each trading day's last reading) with SPY overlaid, 30D / 90D / 1Y / All,
and a **Download CSV** link for Excel. The first time you open the page through the server, the
browser's own 30-day history is imported for days the engine hasn't covered. Back up the whole
history by copying `data\history.db`.

## 4e. Exporting your data

**History & Tools › Tools › Download data for review** saves `btf-data-export-<date>.json`: your full rating
history, the complete inputs and signal readings for the last 30 days, breadth, and data-source status. It's handy
for a spreadsheet or for another AI to analyse. It contains no API keys (the file only says which keys are set).
For the raw rating table there's also `http://localhost:8787/api/history.csv?days=36500`.

## 5. Run it in the background, always on (recommended)

From an **Administrator** PowerShell (right-click PowerShell → *Run as administrator*):

```powershell
cd $HOME\contrarian
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

The server then starts at every boot, with no window and no need to sign in, and restarts itself
if it crashes. Its log is `data\server.log`. Remove it with `scripts\uninstall-autostart.ps1`.

Because the PC stays on 24/7, stop it from sleeping (plugged in):

```powershell
powercfg /change standby-timeout-ac 0
```

## Updating (you click Install)

The server checks GitHub every 15 minutes. When there's a new version, the dashboard shows an
**Update available** banner: **Details** lists each change and the files it touches, **Later** hides it, and
**Install** downloads exactly the version you were shown — nothing newer, and nothing without your click.

- **Page changes**: after installing, click **Reload**. The 24/7 engine picks up the new page by itself.
- **Server changes**: the server restarts itself (a few seconds).
- **Launcher changes** (`server\server.js`): the banner says so; run `scripts\restart.ps1` from an
  Administrator PowerShell (or reboot) afterwards.

It never touches `.env`, `data\` or `brain\` (they are not on GitHub), and it won't install over files you edited
on this PC (it tells you to run `git stash` then `git pull`). Settings in `.env`: `AUTO_UPDATE=off` stops checking;
`AUTO_UPDATE=auto` installs by itself (the old behaviour; not recommended); `AUTO_UPDATE_MINUTES=60` checks less
often. Only the dashboard itself can press Install — requests from other websites are refused.

To update by hand instead:

```powershell
cd $HOME\contrarian
git pull
```

## Troubleshooting

| Problem | Fix |
|---|---|
| `Port 8787 is already in use` | The background server is already running — just open http://localhost:8787. Or set `PORT=` in `.env`. |
| No green **● Local** badge | You opened the file directly or the GitHub page. Use http://localhost:8787. |
| A data source shows FAIL in `--check` | Run it again later; if it keeps failing, that site is blocking automated requests. |
| `node` is not recognized | Open a new PowerShell window after installing Node, or reinstall with winget. |
| Updates aren't arriving | Look at the `update` lines in `data\server.log`. *not a git checkout* → see "Updating"; *tracked files were edited* → run `git stash` then `git pull`. |

## What's local and what isn't

- **On this PC only:** `.env` (API keys) and `data\`: rating history (`history.db`), the engine's latest rating and state, last-good copies of each data source, and the server log.
- **Sent out:** only the data requests themselves, straight from your PC to each provider
  (Yahoo, Cboe, FRED, CNN and the others listed in `server\server.js`). Nothing else is uploaded.
- **On GitHub:** only the code.
