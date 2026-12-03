// The game's option files: "name:value" lines (options.txt, Modern KeyBinding's config/mkb/keys-options.txt) and
// SaveMyKeybinds presets (config/savemykeybinds/<name>.preset.json; the pack ships WASD and Click to Move).
// Parse/write in order, three-way merge on pack updates, and display names for the game-settings page.
const fs = require('fs');
const path = require('path');
const U = require('./util');

// Option files the pack ships whose values the player also changes; updates merge them instead of overwriting.
const PRESETS = 'config/savemykeybinds';
const isPreset = rel => rel.startsWith(PRESETS + '/') && rel.endsWith('.preset.json');
const merged = rel => rel === 'options.txt' || rel === 'config/mkb/keys-options.txt' || isPreset(rel);

const parse = text => {
  const m = new Map();
  for (const l of String(text).replace(/^﻿/, '').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) m.set(l.slice(0, i), l.slice(i + 1)); }
  return m;
};
const serialize = m => [...m].map(([k, v]) => `${k}:${v}`).join('\n') + '\n';
// Presets as the same kind of Map: translation key -> that bind's JSON ({"key":"key.keyboard.w"}).
const load = (text, rel) => {
  if (!isPreset(rel)) return parse(text);
  try { return new Map(Object.entries(JSON.parse(String(text).replace(/^﻿/, '')).keybinds || {}).map(([k, v]) => [k, JSON.stringify(v)])); } catch { return new Map(); }
};
const dump = (m, rel) => (isPreset(rel)
  ? JSON.stringify({ version: 1, keybinds: Object.fromEntries([...m].map(([k, v]) => [k, JSON.parse(v)])) }, null, 2)
  : serialize(m));

// base = the pack's previous copy (null when unknown), theirs = the pack's new copy, mine = the player's file.
// A value the player changed (differs from base) stays, the rest follows the new pack. Without a base every value
// the player already has stays. Options only the player has (from other mods) stay too.
function merge(base, theirs, mine) {
  const out = new Map(theirs);
  for (const [k, v] of mine) if (!theirs.has(k) || !base || base.get(k) !== v) out.set(k, v);
  return out;
}

// ---- display names, read from the same lang files the game uses ----
const GAME_LANG = { 'zh-Hant': 'zh_tw', 'zh-Hans': 'zh_cn', en: 'en_us' };
const json = buf => { try { return JSON.parse(buf.toString('utf8').replace(/^﻿/, '')); } catch { return {}; } };

// want(translationKey) picks the keys to keep. Returns { key: { name, group } }; group = the mod that defines it.
function names(L, feed, lang, want) {
  const code = GAME_LANG[lang] || 'en_us';
  const local = {}, english = {}, group = {}, packs = {};
  const take = (obj, into, g) => { for (const k in obj) if (want(k)) { if (!(k in into)) into[k] = obj[k]; if (g && !(k in group)) group[k] = g; } };
  const isLang = c => n => new RegExp(`^assets/[^/]+/lang/${c}\\.json$`).test(n);

  // resource packs first: they override mod text in game (Savaru_zh_TW fills mods that ship no zh_tw)
  const rp = path.join(L.game, 'resourcepacks');
  for (const f of fs.existsSync(rp) ? fs.readdirSync(rp) : []) {
    const p = path.join(rp, f);
    try {
      if (f.endsWith('.zip')) for (const e of U.zipPick(p, isLang(code))) take(json(e.data), packs);
      else if (fs.statSync(p).isDirectory()) {
        const a = path.join(p, 'assets');
        for (const ns of fs.existsSync(a) ? fs.readdirSync(a) : []) {
          const lf = path.join(a, ns, 'lang', code + '.json');
          if (fs.existsSync(lf)) take(json(fs.readFileSync(lf)), packs);
        }
      }
    } catch {}
  }
  const mods = path.join(L.game, 'mods');
  for (const f of fs.existsSync(mods) ? fs.readdirSync(mods).filter(f => f.endsWith('.jar')) : []) {
    try {
      const es = U.zipPick(path.join(mods, f), n => n === 'fabric.mod.json' || isLang(code)(n) || isLang('en_us')(n));
      const meta = es.find(e => e.name === 'fabric.mod.json');
      const g = (meta && json(meta.data).name) || f.replace(/\.jar$/, '');
      for (const e of es) if (e.name !== 'fabric.mod.json') take(json(e.data), e.name.endsWith(`/${code}.json`) ? local : english, g);
    } catch {}
  }
  // vanilla: en_us sits in the client jar, the other languages in the asset store
  try {
    for (const e of U.zipPick(path.join(L.versions, feed.minecraft, feed.minecraft + '.jar'), n => n === 'assets/minecraft/lang/en_us.json')) take(json(e.data), english, 'Minecraft');
    if (code !== 'en_us') {
      const v = JSON.parse(fs.readFileSync(path.join(L.versions, feed.minecraft, feed.minecraft + '.json'), 'utf8'));
      const idx = JSON.parse(fs.readFileSync(path.join(L.assets, 'indexes', v.assetIndex.id + '.json'), 'utf8'));
      const h = idx.objects[`minecraft/lang/${code}.json`]?.hash;
      if (h) take(json(fs.readFileSync(path.join(L.assets, 'objects', h.slice(0, 2), h))), local, 'Minecraft');
    }
  } catch {}
  const out = {};
  for (const k of new Set([...Object.keys(packs), ...Object.keys(local), ...Object.keys(english), ...Object.keys(group)])) {
    out[k] = { name: packs[k] ?? local[k] ?? english[k] ?? null, group: group[k] || null };
  }
  return out;
}

module.exports = { PRESETS, isPreset, merged, parse, serialize, load, dump, merge, names };

// self-check: node app/core/options.js
if (require.main === module) {
  const assert = require('assert');
  const base = parse('a:1\nb:2\nc:3\n'), theirs = parse('a:1\nb:9\nc:3\nd:4\n'), mine = parse('a:5\nb:2\nc:3\nx:7\n');
  assert.deepStrictEqual([...merge(base, theirs, mine)], [['a', '5'], ['b', '9'], ['c', '3'], ['d', '4'], ['x', '7']]);
  assert.deepStrictEqual([...merge(null, theirs, mine)], [['a', '5'], ['b', '2'], ['c', '3'], ['d', '4'], ['x', '7']]);
  assert.strictEqual(parse('key_key.attack:key.mouse.left:NONE').get('key_key.attack'), 'key.mouse.left:NONE');
  assert.strictEqual(serialize(parse('﻿a:1\r\nb:x:y\r\n')), 'a:1\nb:x:y\n');
  const P = 'config/savemykeybinds/WASD.preset.json', pj = '{"version":1,"keybinds":{"key.jump":{"key":"key.keyboard.space"}}}';
  assert.deepStrictEqual(JSON.parse(dump(load(pj, P), P)), JSON.parse(pj));
  assert.ok(merged(P) && merged('options.txt') && !merged('config/other.txt'));
  console.log('options ok');
}
