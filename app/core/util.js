// Download, hash and unzip helpers. Plain Node, so the core can be exercised without Electron.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable } = require('stream');

const UA = 'SavaruLauncher/' + require('../../package.json').version;

// 12-23: mainland China often can't reach GitHub raw / Mojang / Fabric. Every URL gets a mirror tried after it:
// jsDelivr for raw GitHub files, BMCLAPI for Mojang + Fabric, MCIM for mods (the same files; download() still checks sha1/size).
const MIRRORS = [
  [/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/, 'https://cdn.jsdelivr.net/gh/$1/$2@$3/$4'],
  // 0.8.8: cdn.jsdelivr.net is patchy in mainland China; fastly/gcore are jsDelivr's own hosts that answer there
  [/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/, 'https://fastly.jsdelivr.net/gh/$1/$2@$3/$4'],
  [/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/, 'https://gcore.jsdelivr.net/gh/$1/$2@$3/$4'],
  // GitHub release assets (self-update zip, mods before CF approval) through gh-proxy; download() still checks sha1/size
  [/^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/.*)$/, 'https://gh-proxy.com/$1'],
  [/^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/.*)$/, 'https://ghproxy.net/$1'],
  [/^https:\/\/(?:piston-meta|piston-data|launchermeta|launcher)\.mojang\.com\//, 'https://bmclapi2.bangbang93.com/'],
  [/^https:\/\/resources\.download\.minecraft\.net\//, 'https://bmclapi2.bangbang93.com/assets/'],
  [/^https:\/\/libraries\.minecraft\.net\//, 'https://bmclapi2.bangbang93.com/maven/'],
  [/^https:\/\/maven\.fabricmc\.net\//, 'https://bmclapi2.bangbang93.com/maven/'],
  [/^https:\/\/meta\.fabricmc\.net\//, 'https://bmclapi2.bangbang93.com/fabric-meta/'],
  // mods: MCIM (the mirror PCL/HMCL use) for Modrinth and CurseForge files
  [/^https:\/\/cdn\.modrinth\.com\//, 'https://mod.mcimirror.top/'],
  [/^https:\/\/(?:mediafilez|edge)\.forgecdn\.net\//, 'https://mod.mcimirror.top/'],
];
const withMirrors = url => {
  const out = [url];
  for (const [rx, to] of MIRRORS) if (rx.test(url)) out.push(url.replace(/\?t=\d+$/, '').replace(rx, to));
  return out;
};
// A blocked host can hang for minutes before failing; give up on it if no response starts within 15 s.
async function fetchQuick(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 15000);
  try { return await fetch(url, { headers: { 'User-Agent': UA }, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

async function fetchJson(src) {
  if (!/^https?:/i.test(src)) return JSON.parse(await fsp.readFile(src, 'utf8'));
  let last;
  for (const url of withMirrors(src)) {
    try {
      const res = await fetchQuick(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (e) { last = e; }
  }
  throw last;
}

// The feed changes in place, and jsDelivr can keep serving a copy that is hours old (gcore ignores its own purge).
// When GitHub does not answer, ask every mirror at once and take the newest answer instead of the first one.
async function fetchNewest(src) {
  if (!/^https?:/i.test(src)) return fetchJson(src);
  const get = async (url, ms) => {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res.json();
  };
  try { return await get(src, 8000); } catch (e) {
    const raw = src.replace(/\?t=\d+$/, '');
    const urls = [...withMirrors(src).slice(1), 'https://gh-proxy.com/' + raw, 'https://ghproxy.net/' + raw];
    const got = (await Promise.allSettled(urls.map(u => get(u, 20000)))).filter(r => r.status === 'fulfilled' && r.value?.pack).map(r => r.value);
    if (!got.length) throw e;
    return got.reduce((a, b) => (b.generated || '') > (a.generated || '') ? b : a);
  }
}

// Fetch a JSON and keep a copy, so a later launch works offline from the copy.
async function cachedJson(url, file) {
  try {
    const j = await fetchJson(url);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(j));
    return j;
  } catch (e) {
    if (fs.existsSync(file)) return JSON.parse(await fsp.readFile(file, 'utf8'));
    throw e;
  }
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// task: { path, urls: [..], sha1?, size? }. Writes to .part, checks hash/size, then renames.
async function download(task, onBytes) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of task.urls.flatMap(withMirrors)) {
      let got = 0;
      try {
        await fsp.mkdir(path.dirname(task.path), { recursive: true });
        const res = await fetchQuick(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const h = crypto.createHash('sha1');
        const part = task.path + '.part';
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(part);
          Readable.fromWeb(res.body)
            .on('data', d => { h.update(d); got += d.length; onBytes(d.length); })
            .on('error', reject)
            .pipe(out).on('finish', resolve).on('error', reject);
        });
        const hex = h.digest('hex');
        if (task.sha1 && hex !== task.sha1) throw new Error(`sha1 mismatch (${hex})`);
        if (task.size && got !== task.size) throw new Error(`size ${got} != ${task.size}`);
        await fsp.rename(part, task.path);
        return;
      } catch (e) {
        onBytes(-got); // give the progress bar its bytes back
        last = new Error(`${path.basename(task.path)}: ${e.message} (${url})`);
      }
    }
    await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
  }
  throw last;
}

async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  });
  await Promise.all(workers);
}

// Minimal zip reader: stored + deflate, no zip64 (packs and jars are far below 4 GB).
function unzip(buf) {
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 65557); p--) {
    if (buf.readUInt32LE(p) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    entries.push({
      name,
      read() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + csize);
        if (method === 0) return raw;
        if (method === 8) return zlib.inflateRawSync(raw);
        throw new Error(`zip method ${method} in ${name}`);
      },
    });
  }
  return entries;
}

// Reads only the wanted entries of a zip on disk (central directory + those entries), so scanning hundreds of
// mod jars for a few lang files does not read gigabytes. Same limits as unzip.
function zipPick(file, want) {
  const fd = fs.openSync(file, 'r');
  const at = (len, pos) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b; };
  try {
    const size = fs.fstatSync(fd).size, tail = at(Math.min(size, 65557), Math.max(0, size - 65557));
    let e = -1;
    for (let p = tail.length - 22; p >= 0; p--) if (tail.readUInt32LE(p) === 0x06054b50) { e = p; break; }
    if (e < 0) return [];
    const n = tail.readUInt16LE(e + 10), cd = at(tail.readUInt32LE(e + 12), tail.readUInt32LE(e + 16)), out = [];
    for (let p = 0, k = 0; k < n && p + 46 <= cd.length; k++) {
      const method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), nlen = cd.readUInt16LE(p + 28);
      const local = cd.readUInt32LE(p + 42), name = cd.toString('utf8', p + 46, p + 46 + nlen);
      p += 46 + nlen + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
      if (!want(name)) continue;
      const lh = at(30, local), raw = at(csize, local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28));
      out.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
    }
    return out;
  } finally { fs.closeSync(fd); }
}

// Resolve an entry name under root, refusing anything that would escape it (../, absolute paths).
function safeJoin(root, rel) {
  const out = path.resolve(root, rel);
  if (out !== root && !out.startsWith(root + path.sep)) throw new Error(`unsafe path in archive: ${rel}`);
  return out;
}

module.exports = { UA, fetchJson, fetchNewest, cachedJson, sha1File, sha1, download, pool, unzip, zipPick, safeJoin };
