const { app, BrowserWindow, ipcMain, shell, safeStorage, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const game = require('./core/game');
const auth = require('./core/auth');
const { ping } = require('./core/ping');
const U = require('./core/util');
const O = require('./core/options');
const place = require('./core/place');
const CONFIG = require('./config.json');

// Game files live beside .minecraft, not in Electron's userData (which also holds browser caches).
// HOME is the default folder; the player can move the data to another drive (settings page, see core/place.js).
const HOME = process.env.SAVARU_HOME || path.join(app.getPath('appData'), '.savaru-iv');
const { base: BASE, missing: BASE_MISSING } = place.locate(HOME);
const FEED_URL = process.env.SAVARU_FEED || CONFIG.feedUrl;
const CLIENT_ID = process.env.SAVARU_MSA_CLIENT_ID || CONFIG.msaClientId;
// Dev runs only (npx electron .): a packaged build always requires a Microsoft sign-in.
const DEV_OFFLINE = !app.isPackaged && process.env.SAVARU_DEV_OFFLINE;
// The official launcher's folder (launcher_profiles.json, versions/). SAVARU_MC_DIR points tests elsewhere.
const MC_DIR = process.env.SAVARU_MC_DIR || path.join(app.getPath('appData'), '.minecraft');
const F = {
  settings: path.join(BASE, 'settings.json'),
  account: path.join(BASE, 'account.dat'),
  feed: path.join(BASE, 'cache', 'feed.json'),
};

let win, feed = null, feedOnline = false, busy = false, gameProc = null, loginCancel = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } });

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };
const send = (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d);

const totalMemMb = Math.floor(os.totalmem() / 1048576);
const LANGS = ['zh-Hant', 'zh-Hans', 'en'];
// First run picks the language from Windows: any Chinese → Traditional unless it is the mainland/Singapore form.
function systemLang() {
  const zh = [...app.getPreferredSystemLanguages(), app.getSystemLocale()].map(s => s.toLowerCase()).find(s => s.startsWith('zh'));
  return !zh ? 'en' : /hans|cn|sg/.test(zh) ? 'zh-Hans' : 'zh-Hant';
}
function settings() {
  // launcher: 'official' = hand off to the official Minecraft Launcher (default), 'direct' = our own Microsoft sign-in.
  // width/height 0 = the game's own window size; javaPath '' = the Java the launcher installs; server '' = the feed's.
  const def = { memoryMb: totalMemMb >= 15000 ? 8192 : totalMemMb >= 11000 ? 6144 : 4096, hideOnLaunch: true, uiSound: true, autoUpdate: true, launcher: 'official', lang: systemLang(),
    width: 0, height: 0, javaPath: '', jvmArgs: '', server: '', autoJoin: false, instance: '', instances: [] };
  const s = { ...def, ...readJson(F.settings, {}) };
  if (s.instance && !s.instances.some(i => i.id === s.instance)) s.instance = '';
  return s;
}
// The selected instance's folders (see game.layout).
const LAY = () => game.layout(BASE, settings().instance);
const launchOpts = s => ({ memoryMb: s.memoryMb, inst: s.instance, name: s.instances.find(i => i.id === s.instance)?.name, width: s.width, height: s.height, java: s.javaPath, jvmArgs: s.jvmArgs });

// Account: Microsoft refresh token + the current Minecraft session, encrypted with Windows DPAPI.
function loadAccount() {
  try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(F.account))); } catch { return null; }
}
function saveAccount(a) {
  fs.mkdirSync(BASE, { recursive: true });
  if (a) fs.writeFileSync(F.account, safeStorage.encryptString(JSON.stringify(a)));
  else fs.rmSync(F.account, { force: true });
}
async function session() {
  if (DEV_OFFLINE) return { name: DEV_OFFLINE, uuid: game.offlineUuid(DEV_OFFLINE), token: '0', type: 'legacy' };
  const a = loadAccount();
  if (!a) throw new Error('login_required');
  if (a.mc && a.mc.expiresAt > Date.now() + 10 * 60 * 1000) return a.mc;
  const ms = await auth.refresh(CLIENT_ID, a.refresh);
  const mc = await auth.minecraftLogin(ms.access_token);
  saveAccount({ refresh: ms.refresh_token || a.refresh, mc });
  return mc;
}

async function loadFeed() {
  try {
    if (!FEED_URL) throw new Error('no feed url');
    // The query string skips GitHub's 5-minute raw cache, so a pushed update shows up at once.
    const got = await U.fetchNewest(/^https?:/.test(FEED_URL) ? `${FEED_URL}?t=${Date.now()}` : FEED_URL), saved = readJson(F.feed, null);
    feed = /^https?:/.test(FEED_URL) && saved?.generated > got.generated ? saved : got; // never back to an older mirror copy
    writeJson(F.feed, feed);
    feedOnline = true;
    startSelfUpdate();
  } catch {
    feed = readJson(F.feed, null);
    feedOnline = false;
  }
  return feed;
}

// Self-update (packaged builds only): download the zip named in feed.launcher.download, unpack it under the cache,
// and once nothing is running, quit and let a hidden PowerShell copy it over this install and start it again.
let selfUpdate = null; // { version, state: 'download' | 'ready' | 'error', pct }
async function startSelfUpdate() {
  const L = feed?.launcher;
  if (!app.isPackaged || selfUpdate || !L?.download || !newer(L.version, app.getVersion())) return;
  const report = s => { selfUpdate = s; send('self-update', s); };
  report({ version: L.version, state: 'download', pct: 0 });
  try {
    const dir = path.join(BASE, 'cache', `launcher-${L.version}`), zip = dir + '.zip';
    let got = 0;
    if (!fs.existsSync(zip) || await U.sha1File(zip) !== L.download.sha1) {
      await U.download({ path: zip, urls: [L.download.url], sha1: L.download.sha1, size: L.download.size }, n => {
        got += n;
        const pct = Math.floor((got / L.download.size) * 100);
        if (pct !== selfUpdate.pct) report({ ...selfUpdate, pct });
      });
    }
    // Electron's fs treats any path through an .asar file as the inside of an archive, so writing
    // resources/app.asar fails unless that is switched off while unpacking.
    process.noAsar = true;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const e of U.unzip(fs.readFileSync(zip))) {
        const out = U.safeJoin(dir, e.name);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, e.read());
      }
    } finally { process.noAsar = false; }
    // The zip holds one folder with the exe in it.
    const exe = path.basename(process.execPath);
    const src = [dir, ...fs.readdirSync(dir).map(d => path.join(dir, d))].find(d => fs.existsSync(path.join(d, exe)));
    if (!src) throw new Error(`no ${exe} in the update`);
    report({ ...selfUpdate, state: 'ready' });
    const apply = () => (busy || gameProc ? setTimeout(apply, 3000) : applySelfUpdate(src));
    setTimeout(apply, 2500);
  } catch (e) {
    report({ ...selfUpdate, state: 'error', error: e.message });
  }
}
function applySelfUpdate(src) {
  const q = s => `'${s.replace(/'/g, "''")}'`;
  // ponytail: copies over the old files without deleting any (the folder may hold the player's own files); stale Electron files are harmless.
  const ps = [
    `$p = ${process.pid}; while (Get-Process -Id $p -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }`,
    `robocopy ${q(src)} ${q(path.dirname(process.execPath))} /E /R:20 /W:1 /NFL /NDL /NJH /NJS | Out-Null`,
    `Start-Process -FilePath ${q(process.execPath)}` + (process.argv.length > 1 ? ` -ArgumentList ${process.argv.slice(1).map(a => q(`"${a}"`)).join(',')}` : ''),
  ].join('\n');
  // A detached PowerShell exits at once (no console), and a plain child dies with libuv's kill-on-close job;
  // a Start-Process grandchild breaks away from that job, so the outer one only relays and we quit once it has.
  const relay = `Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${Buffer.from(ps, 'utf16le').toString('base64')}'`;
  const c = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', relay], { stdio: 'ignore', windowsHide: true });
  c.on('exit', () => app.quit());
  c.on('error', () => app.quit());
}

const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

function view() {
  const inst = game.isInstalled(BASE, feed, settings().instance);
  const acc = DEV_OFFLINE ? { name: DEV_OFFLINE } : loadAccount()?.mc;
  return {
    feed: feed && { version: feed.pack.version, minecraft: feed.minecraft, loader: feed.loader, server: feed.server, news: feed.news, files: feed.files.length, sizeMb: Math.round(feed.files.reduce((s, f) => s + f.size, 0) / 1048576) },
    feedOnline,
    installed: inst.version, upToDate: inst.upToDate,
    account: acc ? { name: acc.name } : null,
    loginConfigured: !!CLIENT_ID || !!DEV_OFFLINE,
    settings: settings(), totalMemMb,
    dataDir: BASE, dataMoved: BASE !== HOME,
    launcherVersion: app.getVersion(),
    mods: feed ? feed.files.filter(f => f.path.startsWith('mods/')).map(f => f.path.slice(5)) : [],
    launcherUpdate: feed?.launcher?.version && newer(feed.launcher.version, app.getVersion()) ? feed.launcher : null,
    selfUpdate,
    running: !!gameProc,
  };
}

// The official Minecraft Launcher: the Microsoft Store / Xbox app package, or the older standalone install.
// Returns a function that opens it; throws first when neither is installed.
function officialLauncher() {
  const pkg = 'Microsoft.4297127D64EC6_8wekyb3d8bbwe';
  const exe = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Minecraft Launcher', 'MinecraftLauncher.exe');
  const run = (cmd, args) => () => spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  if (fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Packages', pkg))) return run('explorer.exe', [`shell:AppsFolder\\${pkg}!Minecraft`]);
  if (fs.existsSync(exe)) return run(exe, []);
  throw new Error('no_official_launcher');
}

async function exclusive(fn) {
  if (busy) throw new Error('busy');
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

// Every Play / repair checks the feed again, so a launcher left open still gets the newest pack.
async function ensureInstalled(repair) {
  await loadFeed();
  if (!feed) throw new Error('no_feed');
  await game.install(BASE, feed, { repair, onProgress: p => send('progress', p), inst: settings().instance });
}

// The game holds logs/latest.log open while it runs (from either launcher), and Windows refuses to rename an
// open file, so this also sees a game the official launcher started. Mod jars must not change under it.
function gameRunning() {
  if (gameProc) return true;
  const log = path.join(LAY().game, 'logs', 'latest.log');
  try { fs.renameSync(log, log + '.chk'); fs.renameSync(log + '.chk', log); return false; } catch (e) { return e.code !== 'ENOENT'; }
}

// Auto-update (setting, on by default): once the pack is installed, a newer pack version is installed in the
// background (poll() checks the feed every minute), unless the game is running or another task is busy.
// ponytail: a first install still waits for Play, it is several GB.
async function autoUpdate() {
  if (!settings().autoUpdate || busy || gameRunning()) return;
  const inst = game.isInstalled(BASE, feed, settings().instance);
  if (!feedOnline || !inst.version || inst.upToDate || busy || gameRunning()) return;
  try {
    await exclusive(() => ensureInstalled(false));
    send('auto-update', { ok: true, view: view() });
  } catch (e) { send('auto-update', { ok: false, error: e.message, view: view() }); }
}

// The feed (pack version, launcher version, server) is checked a few seconds after start and then every minute;
// the page hears about any change at once, and auto-update / self-update start from here.
async function poll() {
  if (busy) return;
  const key = () => JSON.stringify([feed?.pack?.version, feed?.launcher?.version, feed?.server, feed?.news?.[0]]);
  const was = key();
  await loadFeed();
  if (key() !== was) send('feed', view());
  await autoUpdate();
}

/* ---------- game settings page: options.txt, Modern KeyBinding's keys file, the SaveMyKeybinds presets ---------- */
const optPath = rel => U.safeJoin(LAY().game, rel);
const readOpt = rel => { try { return O.load(fs.readFileSync(optPath(rel), 'utf8'), rel); } catch { return null; } };
const writeOpt = (rel, m) => { fs.mkdirSync(path.dirname(optPath(rel)), { recursive: true }); fs.writeFileSync(optPath(rel), O.dump(m, rel)); };
// The pack's own values: the copy saved at the last install, else straight from the installed pack zip.
function packDefault(rel) {
  const L = LAY();
  try { return O.load(fs.readFileSync(U.safeJoin(L.overrideBase, rel), 'utf8'), rel); } catch {}
  try {
    const v = JSON.parse(fs.readFileSync(L.state, 'utf8')).packVersion;
    const e = U.zipPick(path.join(L.cache, 'packs', v + '.zip'), n => n === 'overrides/' + rel)[0];
    if (e) return O.load(e.data.toString('utf8'), rel);
  } catch {}
  return new Map();
}
// Options the page edits; anything else in options.txt is left alone.
const OPTIONS = ['renderDistance', 'simulationDistance', 'maxFps', 'guiScale', 'fov', 'gamma', 'fullscreen',
  'fovEffectScale', 'screenEffectScale', 'entityDistanceScaling', 'particles', 'biomeBlendRadius', 'mipmapLevels',
  'enableVsync', 'ao', 'entityShadows', 'bobView', 'mouseSensitivity', 'damageTiltStrength', 'toggleCrouch', 'toggleSprint', 'invertYMouse',
  ...['master', 'music', 'record', 'weather', 'block', 'hostile', 'neutral', 'player', 'ambient', 'voice'].map(c => 'soundCategory_' + c)];
const LABELS = /^(key\.keyboard\.|key\.mouse\.|soundCategory\.|key\.(sneak|sprint)$|options\.(renderDistance|simulationDistance|framerateLimit|framerate\.unlimited|guiScale|guiScale\.auto|fov|gamma|fullscreen|off|fovEffectScale|screenEffectScale|entityDistanceScaling|particles|particles\.(all|decreased|minimal)|biomeBlendRadius|mipmapLevels|vsync|ao|entityShadows|viewBobbing|sensitivity|damageTiltStrength|invertMouse|key\.toggle)$)/;
const bindOf = v => String(v).split(':')[0];
function presets() {
  const dir = optPath(O.PRESETS);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.preset.json')) : [];
  // WASD first, as the pack names them
  return files.map(f => f.slice(0, -'.preset.json'.length)).sort((a, b) => (b === 'WASD') - (a === 'WASD') || a.localeCompare(b));
}
// The preset in use = the one whose binds options.txt matches best (SaveMyKeybinds copies a loaded preset into it).
function activePreset(opts, list) {
  let best = null, bestMiss = Infinity, tie = false;
  for (const name of list) {
    const p = readOpt(`${O.PRESETS}/${name}.preset.json`) || new Map();
    let miss = 0;
    for (const [id, v] of p) { const o = opts.get('key_' + id); if (o !== undefined && bindOf(o) !== JSON.parse(v).key) miss++; }
    if (miss < bestMiss) { best = name; bestMiss = miss; tie = false; } else if (miss === bestMiss) tie = true;
  }
  return tie ? null : best;
}
let namesCache = null;
function gameOptions() {
  const opts = readOpt('options.txt');
  if (!opts) return { installed: false };
  const defs = packDefault('options.txt'), list = presets(), active = activePreset(opts, list);
  const ids = [...opts.keys()].filter(k => k.startsWith('key_')).map(k => k.slice(4));
  const lang = settings().lang, ver = game.isInstalled(BASE, feed, settings().instance).version;
  if (namesCache?.lang !== lang || namesCache?.ver !== ver) {
    const file = path.join(game.layout(BASE).cache, `names2-${ver}-${lang}.json`);
    let n = readJson(file, null);
    if (!n) {
      const want = new Set(ids);
      n = O.names(game.layout(BASE), feed || { minecraft: '1.21.1' }, lang, k => want.has(k) || LABELS.test(k));
      writeJson(file, n);
    }
    namesCache = { lang, ver, names: n };
  }
  const binds = m => Object.fromEntries([...m].map(([id, v]) => [id, JSON.parse(v).key]));
  return {
    installed: true, running: gameRunning(),
    options: Object.fromEntries(OPTIONS.filter(k => opts.has(k)).map(k => [k, opts.get(k)])),
    defaults: Object.fromEntries(OPTIONS.filter(k => defs.has(k)).map(k => [k, defs.get(k)])),
    keys: ids,
    current: Object.fromEntries(ids.map(id => [id, bindOf(opts.get('key_' + id))])),
    presets: list.map(name => {
      const rel = `${O.PRESETS}/${name}.preset.json`;
      return { name, active: name === active, binds: binds(readOpt(rel) || new Map()), defaults: binds(packDefault(rel)) };
    }),
    names: namesCache.names,
  };
}
// { option, value } or { preset, id, key }. Refused while the game runs: it rewrites options.txt itself on exit.
function setGameOption(c = {}) {
  if (gameRunning()) throw new Error('game_running');
  const opts = readOpt('options.txt');
  if (!opts) throw new Error('not_installed');
  if (c.option) {
    if (!OPTIONS.includes(c.option) || !/^[\w.-]{1,16}$/.test(String(c.value))) throw new Error('bad_option');
    opts.set(c.option, String(c.value));
    writeOpt('options.txt', opts);
  } else {
    const key = String(c.key), id = String(c.id);
    if (!/^key\.(keyboard|mouse)\.[\w.]{1,40}$/.test(key) || !opts.has('key_' + id) || !presets().includes(c.preset)) throw new Error('bad_option');
    const rel = `${O.PRESETS}/${c.preset}.preset.json`, p = readOpt(rel) || new Map();
    const inUse = activePreset(opts, presets()) === c.preset;
    p.set(id, JSON.stringify({ ...JSON.parse(p.get(id) || '{}'), key }));
    writeOpt(rel, p);
    if (inUse) {
      opts.set('key_' + id, key);
      writeOpt('options.txt', opts);
      // Modern KeyBinding keeps its own copy (with a modifier after the key) and loads it over options.txt.
      const mkb = readOpt('config/mkb/keys-options.txt');
      if (mkb?.has('key_' + id)) { mkb.set('key_' + id, [key, ...mkb.get('key_' + id).split(':').slice(1)].join(':')); writeOpt('config/mkb/keys-options.txt', mkb); }
    }
  }
  return gameOptions();
}

/* ---------- skin (the launcher's own Microsoft sign-in; the token never leaves this process) ---------- */
const PROFILE = 'https://api.minecraftservices.com/minecraft/profile';
async function skin() {
  const acc = await session();
  const r = await fetch(PROFILE, { headers: { Authorization: 'Bearer ' + acc.token, 'User-Agent': U.UA } });
  if (r.status === 401) throw new Error('login_required');
  if (!r.ok) throw new Error(`profile_${r.status}`);
  const p = await r.json(), s = p.skins?.find(x => x.state === 'ACTIVE');
  let png = null;
  if (s?.url) { const t = await fetch(s.url.replace(/^http:/, 'https:')).catch(() => null); if (t?.ok) png = Buffer.from(await t.arrayBuffer()).toString('base64'); }
  return { name: p.name, variant: String(s?.variant || 'classic').toLowerCase(), png };
}
async function setSkin({ png, variant } = {}) {
  const buf = Buffer.from(String(png || ''), 'base64');
  // PNG signature, then IHDR width/height: 64x64, or the old 64x32 layout
  const ok = buf.length > 24 && buf.length < 1048576 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(16) === 64 && [64, 32].includes(buf.readUInt32BE(20));
  if (!ok) throw new Error('skin_size');
  const acc = await session();
  const form = new FormData();
  form.append('variant', variant === 'slim' ? 'slim' : 'classic');
  form.append('file', new Blob([buf], { type: 'image/png' }), 'skin.png');
  const r = await fetch(PROFILE + '/skins', { method: 'POST', headers: { Authorization: 'Bearer ' + acc.token, 'User-Agent': U.UA }, body: form });
  if (r.status === 401) throw new Error('login_required');
  if (!r.ok) throw new Error(`skin_upload_${r.status}`);
  return skin();
}

// Game window, Java and server fields of a settings change; a value that does not check out keeps the old one.
function checkLaunch(s, cur) {
  const size = (v, min, max, d) => (v === undefined ? d : Number(v) === 0 ? 0 : Number.isInteger(Number(v)) && v >= min && v <= max ? Number(v) : d);
  const java = s.javaPath === undefined ? cur.javaPath : s.javaPath === '' || (/^javaw?\.exe$/i.test(path.basename(String(s.javaPath))) && fs.existsSync(String(s.javaPath))) ? String(s.javaPath) : cur.javaPath;
  const args = s.jvmArgs === undefined ? cur.jvmArgs : String(s.jvmArgs).replace(/[\r\n]+/g, ' ').trim().slice(0, 1000);
  const server = s.server === undefined ? cur.server : /^([a-zA-Z0-9.-]{1,253}(:\d{1,5})?)?$/.test(String(s.server).trim()) ? String(s.server).trim() : cur.server;
  return { width: size(s.width, 640, 7680, cur.width), height: size(s.height, 480, 4320, cur.height), javaPath: java, jvmArgs: args, server, autoJoin: s.autoJoin ?? cur.autoJoin };
}

/* ---------- mods page: the selected instance's mods folder; switching off = renaming to .jar.disabled ---------- */
const modInfo = new Map(); // file|size|mtime → { id, name, version }
function mods() {
  const dir = path.join(LAY().game, 'mods');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /\.jar(\.disabled)?$/.test(f)) : [];
  const pack = new Set([...(feed?.files || []).map(f => f.path), ...Object.keys(readJson(LAY().state, {}).overrides || {})].filter(p => p.startsWith('mods/')).map(p => p.slice(5)));
  return { running: gameRunning(), list: files.map(f => {
    const full = path.join(dir, f), st = fs.statSync(full), key = `${f}|${st.size}|${st.mtimeMs}`;
    if (!modInfo.has(key)) {
      let m = {};
      try { const e = U.zipPick(full, n => n === 'fabric.mod.json')[0]; if (e) m = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, '')); } catch {}
      modInfo.set(key, { id: m.id || '', name: typeof m.name === 'string' ? m.name : '', version: typeof m.version === 'string' ? m.version : '' });
    }
    const jar = f.replace(/\.disabled$/, '');
    return { file: jar, on: f === jar, pack: pack.has(jar), size: st.size, ...modInfo.get(key) };
  }).sort((a, b) => (a.name || a.file).localeCompare(b.name || b.file)) };
}
function modToggle({ file, on } = {}) {
  if (gameRunning()) throw new Error('game_running');
  const dir = path.join(LAY().game, 'mods'), jar = path.basename(String(file));
  if (!/\.jar$/.test(jar)) throw new Error('bad_option');
  const [from, to] = on ? [jar + '.disabled', jar] : [jar, jar + '.disabled'];
  if (fs.existsSync(path.join(dir, from))) fs.renameSync(path.join(dir, from), path.join(dir, to));
  return mods();
}

/* ---------- logs page: latest.log and crash reports; "report" uploads one to mclo.gs and returns its link ---------- */
function logFiles() {
  const L = LAY(), out = [];
  const add = (rel, label) => { try { const st = fs.statSync(path.join(L.game, rel)); out.push({ rel, label, size: st.size, at: st.mtimeMs }); } catch {} };
  add('logs/latest.log', 'latest.log');
  const cr = path.join(L.game, 'crash-reports');
  if (fs.existsSync(cr)) for (const f of fs.readdirSync(cr).filter(f => f.endsWith('.txt')).sort().reverse().slice(0, 10)) add('crash-reports/' + f, f);
  return out;
}
const logPath = rel => { if (!logFiles().some(f => f.rel === rel)) throw new Error('bad_option'); return path.join(LAY().game, rel); };
function logRead(rel) {
  const file = logPath(rel), size = fs.statSync(file).size, n = Math.min(size, 262144), b = Buffer.alloc(n);
  const fd = fs.openSync(file, 'r'); try { fs.readSync(fd, b, 0, n, size - n); } finally { fs.closeSync(fd); }
  return { text: b.toString('utf8'), cut: size > n };
}
async function logUpload(rel) {
  const text = fs.readFileSync(logPath(rel), 'utf8').slice(-10 * 1048576); // mclo.gs takes up to 10 MB
  const r = await fetch('https://api.mclo.gs/1/log', { method: 'POST', headers: { 'User-Agent': U.UA }, body: new URLSearchParams({ content: text }) }).catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null;
  if (!j?.success || !/^https:\/\//.test(j.url)) throw new Error('upload_failed');
  clipboard.writeText(j.url);
  return j.url;
}

const handlers = {
  init: async () => { await loadFeed(); return view(); },
  refresh: async () => { await loadFeed(); return view(); },
  install: ({ repair } = {}) => exclusive(async () => { await ensureInstalled(repair); return view(); }),
  play: () => exclusive(async () => {
    if (gameProc) throw new Error('already_running');
    // Official mode: install, then hand off to the official launcher, which does its own sign-in.
    if (!DEV_OFFLINE && settings().launcher !== 'direct') {
      const launch = officialLauncher();
      await ensureInstalled(false);
      await game.officialProfile(BASE, feed, MC_DIR, { ...launchOpts(settings()), icon: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'img', 'profile-icon.png')).toString('base64') });
      launch();
      return { ...view(), official: true };
    }
    const acc = await session();
    await ensureInstalled(false);
    send('progress', { phase: 'launch' });
    const s = settings();
    const cmd = game.launchCommand(BASE, feed, acc, { ...launchOpts(s), msaClientId: CLIENT_ID, server: s.autoJoin ? s.server || feed.server?.address : '' });
    gameProc = spawn(cmd.java, cmd.args, { cwd: cmd.cwd, stdio: 'ignore', windowsHide: false });
    const started = Date.now();
    gameProc.on('exit', code => {
      gameProc = null;
      if (win && !win.isDestroyed()) { win.show(); win.focus(); }
      send('game', { running: false, code, seconds: Math.round((Date.now() - started) / 1000) });
    });
    gameProc.on('error', e => { gameProc = null; send('game', { running: false, error: e.message }); });
    send('game', { running: true });
    if (s.hideOnLaunch) setTimeout(() => gameProc && win.hide(), 4000);
    return view();
  }),
  login: async () => {
    if (!CLIENT_ID) throw new Error('login_not_configured');
    loginCancel = false;
    const dc = await auth.startDeviceLogin(CLIENT_ID);
    send('login-code', { code: dc.user_code, uri: dc.verification_uri });
    const ms = await auth.pollDeviceLogin(CLIENT_ID, dc, () => loginCancel);
    const mc = await auth.minecraftLogin(ms.access_token);
    saveAccount({ refresh: ms.refresh_token, mc });
    return view();
  },
  'login-cancel': () => { loginCancel = true; },
  logout: () => { saveAccount(null); return view(); },
  settings: s => {
    const cur = settings();
    const next = { memoryMb: Math.max(2048, Math.min(Number(s.memoryMb) || cur.memoryMb, totalMemMb - 1024)), hideOnLaunch: s.hideOnLaunch ?? cur.hideOnLaunch, uiSound: s.uiSound ?? cur.uiSound, autoUpdate: s.autoUpdate ?? cur.autoUpdate,
      launcher: ['official', 'direct'].includes(s.launcher) ? s.launcher : cur.launcher, lang: LANGS.includes(s.lang) ? s.lang : cur.lang,
      ...checkLaunch(s, cur), instances: cur.instances, instance: s.instance !== undefined && (s.instance === '' || cur.instances.some(i => i.id === s.instance)) ? s.instance : cur.instance };
    writeJson(F.settings, next);
    if (next.autoUpdate && !cur.autoUpdate) setTimeout(autoUpdate, 500);
    return view();
  },
  ping: async () => { if (!feed?.server) return null; try { return await ping(feed.server.address); } catch { return null; } },
  open: what => {
    const L = LAY();
    const target = { game: L.game, logs: path.join(L.game, 'logs'), crash: path.join(L.game, 'crash-reports'), mods: path.join(L.game, 'mods') }[what];
    if (target) { fs.mkdirSync(target, { recursive: true }); return shell.openPath(target); }
  },
  link: url => { if (/^https:\/\//.test(url)) return shell.openExternal(url); },
  // Comment wall: posts go to a one-question Google Form as "【name】text"; reads come from its response
  // sheet's gviz JSON (columns A = timestamp, B = answer, newest first). null = not configured in the feed yet.
  // ponytail: no server-side moderation, the owner deletes rows in the sheet.
  comments: async () => {
    const c = feed?.launcher?.comments;
    if (!c) return null;
    const t = await (await fetch(c.read)).text();
    return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)).table.rows.map(r => {
      const s = String(r.c[1]?.v ?? ''), m = s.match(/^【([^】]{1,16})】([\s\S]*)$/);
      return { at: r.c[0]?.f ?? '', name: m ? m[1] : '玩家', text: (m ? m[2] : s).trim() };
    }).filter(r => r.text);
  },
  comment: async ({ name, text } = {}) => {
    const c = feed?.launcher?.comments;
    if (!c) throw new Error('comments_off');
    name = String(name ?? '').replace(/[【】\s]+/g, ' ').trim().slice(0, 16);
    text = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!name || !text) throw new Error('comment_empty');
    const r = await fetch(c.post, { method: 'POST', body: new URLSearchParams({ [c.entry]: `【${name}】${text}` }) }).catch(() => null);
    if (!r?.ok) throw new Error('comment_failed');
  },
  'game-options': () => gameOptions(),
  mods: () => mods(),
  'mod-toggle': c => modToggle(c),
  logs: () => logFiles(),
  'log-read': rel => logRead(String(rel)),
  'log-upload': rel => logUpload(String(rel)),
  // Moves everything (game, saves, settings) to the picked folder, or back to the default one, then starts again from there.
  'data-move': ({ home } = {}) => exclusive(async () => {
    if (gameRunning()) throw new Error('game_running');
    let picked = null;
    if (!home) {
      const dev = !app.isPackaged && process.env.SAVARU_DEV_PICK; // tests skip the dialog
      const r = dev ? { filePaths: [dev] } : await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return view();
      picked = r.filePaths[0];
    }
    await place.move(HOME, BASE, picked, p => send('progress', { phase: 'move', ...p }));
    app.relaunch();
    app.exit();
  }),
  'pick-java': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Java', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return view();
    let p = r.filePaths[0];
    const w = path.join(path.dirname(p), 'javaw.exe');
    if (/^java\.exe$/i.test(path.basename(p)) && fs.existsSync(w)) p = w; // javaw opens no console window
    return handlers.settings({ javaPath: p });
  },
  // Instances: extra game folders beside the main one (see game.layout). The pack installs into one on its first Play.
  'instance-add': name => {
    if (busy || gameRunning()) throw new Error('busy');
    const s = settings(), n = String(name ?? '').trim().slice(0, 24);
    if (!n || s.instances.length >= 10) throw new Error('bad_option');
    const id = Date.now().toString(36);
    writeJson(F.settings, { ...s, instances: [...s.instances, { id, name: n }], instance: id });
    return view();
  },
  'instance-del': async id => {
    if (busy || gameRunning()) throw new Error('busy');
    const s = settings();
    if (!id || !s.instances.some(i => i.id === id)) throw new Error('bad_option');
    const L = game.layout(BASE, id);
    // to the Recycle Bin, saves included, so a wrong click can be undone
    if (fs.existsSync(L.game)) await shell.trashItem(L.game);
    for (const f of [L.state, L.overrideBase]) fs.rmSync(f, { recursive: true, force: true });
    writeJson(F.settings, { ...s, instances: s.instances.filter(i => i.id !== id), instance: s.instance === id ? '' : s.instance });
    return view();
  },
  'game-option-set': c => setGameOption(c),
  skin: () => skin(),
  'skin-set': s => setSkin(s),
  copy: text => clipboard.writeText(String(text)),
  win: action => { if (action === 'min') win.minimize(); else if (action === 'close') win.close(); },
};

// Errors cross IPC as plain codes so the page can show its own wording.
for (const [ch, fn] of Object.entries(handlers)) {
  ipcMain.handle(ch, async (e, arg) => {
    try { return { ok: true, value: await fn(arg) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

// The chosen folder is gone (drive not connected): wait for it, or go back to the default folder. Never installs anew by itself.
function askMissing() {
  const zh = systemLang() !== 'en', cn = systemLang() === 'zh-Hans';
  while (!fs.existsSync(BASE)) {
    const r = dialog.showMessageBoxSync({
      type: 'warning', title: 'Savaru IV', cancelId: 2, noLink: true,
      message: (cn ? '找不到游戏数据文件夹：' : zh ? '找不到遊戲資料夾：' : 'The game data folder is missing: ') + BASE,
      detail: cn ? '如果它在外接硬盘上，请先接上再重试。' : zh ? '如果它在外接硬碟上，請先接上再重試。' : 'If it is on an external drive, connect the drive and try again.',
      buttons: cn ? ['重试', '改用默认位置', '退出'] : zh ? ['重試', '改用預設位置', '離開'] : ['Try again', 'Use the default folder', 'Quit'],
    });
    if (r === 2) return app.exit();
    if (r === 1) { place.forget(HOME); app.relaunch(); return app.exit(); }
  }
}

app.whenReady().then(() => {
  if (BASE_MISSING) { askMissing(); if (!fs.existsSync(BASE)) return; }
  feed = readJson(F.feed, null); // the last feed, so the server status can be asked before the network answers
  // First start after a move: drop the old copy, and point the official launcher's profile at the new folder.
  if (place.cleanup(HOME, BASE) && feed && settings().launcher !== 'direct' && game.isInstalled(BASE, feed, settings().instance).version) {
    game.officialProfile(BASE, feed, MC_DIR, { ...launchOpts(settings()), icon: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'img', 'profile-icon.png')).toString('base64') }).catch(() => {});
  }
  win = new BrowserWindow({
    width: 1200, height: 720, minWidth: 1040, minHeight: 640,
    frame: false, backgroundColor: '#15120e', show: false,
    title: 'Savaru IV Launcher', icon: path.join(__dirname, 'img', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  // Dev only: SAVARU_DEV_SHOT=<png> captures the window once the page settles (after SAVARU_DEV_JS runs).
  if (process.env.SAVARU_DEV_SHOT) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      if (process.env.SAVARU_DEV_JS) await win.webContents.executeJavaScript(process.env.SAVARU_DEV_JS).catch(() => {});
      setTimeout(async () => { fs.writeFileSync(process.env.SAVARU_DEV_SHOT, (await win.webContents.capturePage()).toPNG()); if (process.env.SAVARU_DEV_QUIT) app.quit(); }, 2500);
    }, 1500));
  }
  win.webContents.setWindowOpenHandler(({ url }) => { handlers.link(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  setTimeout(poll, 3000);
  setInterval(poll, 60 * 1000);
});
app.on('window-all-closed', () => app.quit());
