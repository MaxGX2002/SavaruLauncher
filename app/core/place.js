// Where the game data lives. location.json in the default folder (%APPDATA%\.savaru-iv) names another folder once the
// player moves the data to a different drive: { dir, old } - `old` is the copy to delete after the first start from `dir`.
const fs = require('fs');
const path = require('path');

const NAME = 'Savaru IV';
const file = home => path.join(home, 'location.json');
const read = home => { try { return JSON.parse(fs.readFileSync(file(home), 'utf8')); } catch { return {}; } };
const write = (home, v) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(file(home), JSON.stringify(v)); };
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** { base, missing } - missing when the chosen folder is not there (drive unplugged): the caller must ask, never install anew. */
function locate(home) {
  const { dir } = read(home);
  return { base: dir || home, missing: !!dir && !fs.existsSync(dir) };
}

// Files under dir, sizes included; links are followed, so what they point at is copied too.
function list(dir, rel = '', out = []) {
  for (const e of fs.readdirSync(path.join(dir, rel))) {
    const r = path.join(rel, e);
    if (r === 'location.json') continue;
    const s = fs.statSync(path.join(dir, r));
    if (s.isDirectory()) { out.push({ rel: r, dir: true, size: 0 }); list(dir, r, out); } else out.push({ rel: r, size: s.size });
  }
  return out;
}

/** Copies base to `<picked>\Savaru IV` (or back home) and points location.json there. Throws a code, leaving the old place in use. */
async function move(home, base, picked, onProgress) {
  // Electron's fs reads any .asar file as a folder; the self-update cache holds one.
  process.noAsar = true;
  try { return await copyTo(home, base, picked, onProgress); } finally { process.noAsar = false; }
}
async function copyTo(home, base, picked, onProgress = () => {}) {
  const target = picked ? path.join(picked, NAME) : home;
  if (inside(target, base) && !(target === home && base !== home)) throw new Error('place_inside');
  if (target !== home && fs.existsSync(target) && fs.readdirSync(target).length) throw new Error('place_used');
  const files = list(base), total = files.reduce((s, f) => s + f.size, 0);
  try { fs.mkdirSync(target, { recursive: true }); fs.writeFileSync(path.join(target, '.w'), ''); fs.rmSync(path.join(target, '.w')); } catch { throw new Error('place_denied'); }
  const st = fs.statfsSync(target);
  if (st.bavail * st.bsize < total + 512 * 1048576) throw new Error('place_full');
  let done = 0;
  try {
    for (const f of files.filter(f => f.dir)) fs.mkdirSync(path.join(target, f.rel), { recursive: true });
    const queue = files.filter(f => !f.dir);
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let f; (f = queue.shift());) {
        const to = path.join(target, f.rel);
        await fs.promises.copyFile(path.join(base, f.rel), to);
        if ((await fs.promises.stat(to)).size !== f.size) throw new Error('place_failed');
        onProgress({ done: done += f.size, total });
      }
    }));
  } catch {
    clear(target, home);
    throw new Error('place_failed');
  }
  write(home, target === home ? { old: base } : { dir: target, old: base });
  return target;
}

function clear(dir, home) {
  if (dir !== home) return fs.rmSync(dir, { recursive: true, force: true });
  for (const e of fs.readdirSync(dir)) if (e !== 'location.json') fs.rmSync(path.join(dir, e), { recursive: true, force: true });
}

/** After a start from the new place: removes the copy left behind. Kept for the next start if a file is still in use. True after a move. */
function cleanup(home, base) {
  const v = read(home);
  if (!v.old || v.old === base) return false;
  // only ever the folder this launcher made
  if (v.old !== home && path.basename(v.old) !== NAME) return false;
  process.noAsar = true;
  try { if (fs.existsSync(v.old)) clear(v.old, home); } catch { return true; } finally { process.noAsar = false; }
  if (v.dir) write(home, { dir: v.dir }); else fs.rmSync(file(home), { force: true });
  return true;
}

module.exports = { locate, move, cleanup, forget: home => fs.rmSync(file(home), { force: true }) };

// Self-check: node app/core/place.js
if (require.main === module) (async () => {
  const assert = require('assert'), os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'place-')), home = path.join(root, 'home'), d = path.join(root, '遊戲 D');
  fs.mkdirSync(path.join(home, 'game', 'saves', '新的世界'), { recursive: true }); fs.mkdirSync(path.join(home, 'empty')); fs.mkdirSync(d);
  fs.writeFileSync(path.join(home, 'settings.json'), '{}'); fs.writeFileSync(path.join(home, 'game', 'saves', '新的世界', 'level.dat'), 'x'.repeat(5000));
  assert.deepStrictEqual(locate(home), { base: home, missing: false });
  await assert.rejects(move(home, home, path.join(home, 'game')), /place_inside/);
  let last; const t = await move(home, home, d, p => { last = p; });
  assert.strictEqual(last.done, last.total);
  assert.deepStrictEqual(locate(home), { base: t, missing: false });
  assert.ok(fs.existsSync(path.join(home, 'settings.json'))); // still there until the new place has started
  cleanup(home, t);
  assert.deepStrictEqual(fs.readdirSync(home), ['location.json']);
  assert.ok(fs.existsSync(path.join(t, 'empty')) && fs.statSync(path.join(t, 'game', 'saves', '新的世界', 'level.dat')).size === 5000);
  await assert.rejects(move(home, t, d), /place_inside/);
  fs.renameSync(t, t + '-off'); assert.ok(locate(home).missing); fs.renameSync(t + '-off', t);
  await move(home, t, null); assert.strictEqual(locate(home).base, home); cleanup(home, home);
  assert.ok(!fs.existsSync(t) && fs.existsSync(path.join(home, 'settings.json')) && !fs.existsSync(file(home)));
  fs.mkdirSync(t); fs.writeFileSync(path.join(t, 'mine.txt'), ''); await assert.rejects(move(home, home, d), /place_used/);
  assert.ok(fs.existsSync(path.join(t, 'mine.txt')) && locate(home).base === home);
  fs.rmSync(root, { recursive: true }); console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
