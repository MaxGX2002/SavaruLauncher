// 12-23 check: with GitHub raw / Mojang / Fabric "blocked", fetchJson + download still succeed through the mirrors.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const real = fetch;
globalThis.fetch = (url, o) => /raw\.githubusercontent|mojang\.com|minecraft\.net|fabricmc\.net|modrinth\.com|forgecdn\.net/.test(url)
  ? Promise.reject(new Error('blocked ' + url)) : real(url, o);
const U = require('../app/core/util.js');
(async () => {
  const feed = await U.fetchJson('https://raw.githubusercontent.com/MaxGX2002/SavaruLauncher/main/feed/launcher.json?t=' + Date.now());
  assert(feed.launcher && feed.launcher.version, 'feed via jsDelivr');
  const vm = await U.fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  assert(vm.versions.length > 100, 'manifest via BMCLAPI');
  const fab = await U.fetchJson('https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.20.1/profile/json');
  assert(fab.id, 'fabric profile via BMCLAPI');
  const f = path.join(os.tmpdir(), 'mirror-check.jar');
  await U.download({ path: f, urls: ['https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.16.10/fabric-loader-0.16.10.jar'], size: 1387408 }, () => {});
  fs.rmSync(f);
  const mod = require('../feed/launcher.json').files.find(x => x.urls[0].includes('forgecdn'));
  await U.download({ path: f, urls: mod.urls, sha1: mod.sha1, size: mod.size }, () => {});
  fs.rmSync(f);
  console.log('mirror-check OK: feed', feed.launcher.version, '| manifest', vm.versions.length, '| fabric', fab.id);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
