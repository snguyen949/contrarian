// BTF local server — launcher, auto-updater and watchdog.
//
//   node server/server.js            start the dashboard (http://127.0.0.1:8787)
//   node server/server.js --check    test every data source once and exit
//
// This small process runs the real server (server/app.js) as a child and:
//   • restarts it if it crashes (5 s, backing off to 60 s)
//   • every AUTO_UPDATE_MINUTES (default 15) checks GitHub for a newer version of this folder and
//     reports it to the dashboard ("Update available" banner with the list of changes). Nothing is
//     installed until you click Install there. Installing is a fast-forward `git merge` to exactly the
//     version you were shown — only when the folder is a git checkout with no local edits to tracked
//     files and no local commits. If files in server/ changed, the server restarts itself.
//     AUTO_UPDATE in .env: (empty) or "ask" = click to install (default) · "auto" = install by itself
//     · "off" = don't check.
// .env, data\ and your API keys are never touched (they are not in git).

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP = path.join(HERE, 'app.js');
const DATA_DIR = path.join(ROOT, 'data');
const LOG_FILE = path.join(DATA_DIR, 'server.log');
const STATUS_FILE = path.join(DATA_DIR, 'update.json');
const args = process.argv.slice(2);

// --check: run once in the foreground, no supervision
if (args.includes('--check')) {
  const c = spawn(process.execPath, [APP, ...args], { cwd: ROOT, stdio: 'inherit' });
  c.on('exit', code => process.exit(code ?? 1));
} else {
  supervise();
}

function supervise() {
  try { if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env')); } catch {}
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const log = (...p) => {
    const line = `${new Date().toISOString()} update ${p.join(' ')}`;
    console.log(line);
    try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
  };

  // ---- child server with restart-on-exit ----
  let child = null, stopping = false, restartWanted = false, backoff = 5000, startedAt = 0;
  const start = () => {
    startedAt = Date.now();
    child = spawn(process.execPath, [APP, ...args], { cwd: ROOT, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true });
    // The dashboard's Install button reaches us through the server (POST /api/update/install)
    child.on('message', m => { if (m && m.type === 'install-update') onInstallRequest(); });
    child.on('exit', code => {
      child = null;
      if (stopping) return process.exit(0);
      if (restartWanted) { restartWanted = false; backoff = 5000; return start(); }
      if (code === 1 && Date.now() - startedAt < 8000) {
        // Failed at startup (e.g. port already in use, Node too old) — don't spin
        log(`server exited at startup (code ${code}); retrying in 60 s`);
        return setTimeout(start, 60000);
      }
      log(`server stopped (code ${code}); restarting in ${backoff / 1000} s`);
      setTimeout(start, backoff); backoff = Math.min(backoff * 2, 60000);
    });
  };
  const restart = () => {
    if (!child) return start();
    restartWanted = true;
    try { child.send('shutdown'); } catch { child.kill(); }
    setTimeout(() => { if (child && restartWanted) child.kill(); }, 10000);
  };
  const stop = () => { stopping = true; if (child) { try { child.send('shutdown'); } catch { child.kill(); } setTimeout(() => process.exit(0), 5000); } else process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  let onInstallRequest = () => log('install requested, but updates are off');
  start();

  // ---- updates from GitHub: check, show, install on request ----
  const mode = (process.env.AUTO_UPDATE || 'ask').trim().toLowerCase() || 'ask';
  const minutes = Math.max(5, parseInt(process.env.AUTO_UPDATE_MINUTES || '15', 10) || 15);
  if (mode === 'off') return log('updates off (AUTO_UPDATE=off in .env)');
  if (!fs.existsSync(path.join(ROOT, '.git'))) return log('updates off: this folder is not a git checkout (see SETUP-WINDOWS.md, "Updating")');

  const git = (...a) => new Promise((res, rej) =>
    execFile('git', a, { cwd: ROOT, windowsHide: true, timeout: 120000 }, (e, out, err) => e ? rej(new Error((err || e.message).trim().split('\n')[0])) : res(out.trim())));
  const status = s => { try { fs.writeFileSync(STATUS_FILE, JSON.stringify({ ...s, mode, checkedAt: new Date().toISOString() })); } catch {} };
  let lastNote = '', offered = null, installing = false;
  const note = msg => { if (msg !== lastNote) { log(msg); lastNote = msg; } };

  async function check() {
    if (installing) return;
    try {
      const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');
      if (branch === 'HEAD') return note('skipped: not on a branch');
      await git('fetch', '--quiet', 'origin', branch);
      const target = await git('rev-parse', 'FETCH_HEAD');
      const behind = +(await git('rev-list', '--count', 'HEAD..' + target));
      const ahead = +(await git('rev-list', '--count', target + '..HEAD'));
      if (!behind) { offered = null; status({ state: 'current', branch }); return note(`up to date (${branch})`); }
      if (ahead) { offered = null; status({ state: 'blocked', reason: 'local commits', branch, count: behind }); return note(`${behind} update(s) available but this folder has local commits — run git pull yourself`); }
      if (await git('status', '--porcelain', '--untracked-files=no')) {
        offered = null;
        status({ state: 'blocked', reason: 'local edits', branch, count: behind });
        return note(`${behind} update(s) available but tracked files were edited here — run "git stash" then "git pull"`);
      }
      // What's in it: commit titles and changed files (shown to you before you install)
      const commits = (await git('log', '--format=%h%x09%cs%x09%s', '-n', '20', 'HEAD..' + target)).split('\n').filter(Boolean)
        .map(l => { const [id, date, ...t] = l.split('\t'); return { id, date, title: t.join('\t').slice(0, 200) }; });
      const files = (await git('diff', '--name-only', 'HEAD', target)).split('\n').filter(Boolean);
      offered = { branch, target, count: behind, commits, files,
        serverChanged: files.some(f => f.startsWith('server/')), launcherChanged: files.includes('server/server.js') };
      if (mode === 'auto') return install();
      status({ state: 'available', ...offered, target: target.slice(0, 12) });
      note(`${behind} update(s) available (${target.slice(0, 7)}) — waiting for Install in the dashboard`);
    } catch (e) {
      status({ state: 'error', error: e.message });
      note('check failed: ' + e.message + (/ENOENT|not recognized/i.test(e.message) ? ' (is Git installed? winget install Git.Git)' : ''));
    }
  }
  // Installs exactly the version that was shown (never something pushed after you looked)
  async function install() {
    if (installing || !offered) return log('install requested, but no update is waiting');
    installing = true;
    const o = offered;
    try {
      status({ state: 'installing', ...o, target: o.target.slice(0, 12) });
      if (await git('status', '--porcelain', '--untracked-files=no')) throw new Error('tracked files were edited here — run "git stash" then "git pull"');
      const before = await git('rev-parse', 'HEAD');
      await git('merge', '--ff-only', '--quiet', o.target);
      const after = await git('rev-parse', 'HEAD');
      log(`installed ${before.slice(0, 7)} → ${after.slice(0, 7)} (${o.files.length} file(s)): ${o.commits[0] ? o.commits[0].title : ''}`);
      offered = null; lastNote = '';
      status({ state: 'updated', branch: o.branch, from: before.slice(0, 7), to: after.slice(0, 7), files: o.files, subject: o.commits[0] ? o.commits[0].title : '', count: o.count, at: new Date().toISOString() });
      if (o.launcherChanged) log('the launcher itself changed — it takes effect at the next reboot or scripts\\restart.ps1');
      if (o.serverChanged) { log('server code changed — restarting the server'); restart(); }
    } catch (e) {
      status({ state: 'error', error: 'install failed: ' + e.message });
      log('install failed: ' + e.message);
    } finally { installing = false; }
  }
  onInstallRequest = () => { log('install requested from the dashboard'); install(); };
  log(mode === 'auto' ? `updates: automatic, checking GitHub every ${minutes} min` : `updates: checking GitHub every ${minutes} min; install from the dashboard when you're ready`);
  setTimeout(check, (parseInt(process.env.AUTO_UPDATE_DELAY_SEC || '60', 10) || 60) * 1000);
  setInterval(check, minutes * 60000);
}
