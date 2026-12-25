'use strict';
const api = window.savaru;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n).toLocaleString('zh-TW');
const mb = b => `${num(Math.round(b / 1048576))} MB`;
const gb = m => `${(m / 1024).toFixed(1)} GB`;

// The pack's cover art, a 30 s loop of v3.0 combat (media/reel-loop.mp4), a dungeon fight, then the user's own two
// shots (the village road, the dungeon party screen). pos keeps each picture's subject in frame. Reduced motion skips the video.
const ART = [
  { src: 'ruins.jpg', pos: '28% 50%' },
  { video: true },
  { src: 'combat-1.jpg', pos: '50% 50%' },
  { src: 'field.jpg', pos: '50% 50%' },
  { src: 'party.jpg', pos: '50% 45%' },
].filter(a => !a.video || !matchMedia('(prefers-reduced-motion: reduce)').matches);

const ERR = {
  login_not_configured: '這個版本的啟動器還沒有設定 Microsoft 登入。',
  app_not_approved: 'Microsoft 登入還沒通過 Mojang 審核，暫時無法登入。',
  no_minecraft: '這個 Microsoft 帳號沒有 Minecraft Java 版。',
  no_xbox_profile: '這個帳號還沒有 Xbox 個人檔案，請先到 xbox.com 登入一次再回來。',
  child_account: '未成年帳號需要家長在 Xbox 家庭設定中允許。',
  region_blocked: '你所在的地區無法使用 Xbox Live。',
  expired: '登入代碼已過期，請重新登入。',
  busy: '正在處理其他工作，請稍候。',
  already_running: '遊戲已經在執行中。',
  no_feed: '無法取得模組包資訊，請檢查網路連線後再試一次。',
  no_official_launcher: '找不到官方 Minecraft 啟動器，請先安裝。',
  comment_empty: '請填寫名稱和留言。',
  comment_failed: '留言送出失敗，請稍後再試。',
  comments_off: '留言板還沒開放。',
  game_running: '遊戲執行中，關閉遊戲後才能修改遊戲設定。',
  not_installed: '請先安裝模組包。',
  bad_option: '這個設定值無法使用。',
  skin_size: '皮膚必須是 64×64 或 64×32 的 PNG 圖檔。',
  upload_failed: '上傳失敗，請稍後再試。',
  place_inside: '不能搬到目前的遊戲資料夾裡面，請選其他位置。',
  place_used: '這個位置已經有「Savaru IV」資料夾，而且裡面有檔案，請選其他位置。',
  place_denied: '無法在這個位置寫入檔案，請選其他資料夾。',
  place_full: '這個磁碟的空間不足，請選其他位置。',
  place_failed: '搬移失敗，遊戲資料仍留在原本的位置。請再試一次。',
};
const errText = e => {
  const m = e?.message || String(e);
  if (/^skin_upload_/.test(m)) return t('皮膚上傳失敗（{code}），請稍後再試。', { code: m.slice(12) });
  return ERR[m] ? t(ERR[m]) : t('發生錯誤：') + m;
};

let V = null, phase = null, running = false, pendingPlay = false, loginUri = null;

/* ---------- status line ---------- */
function setStatus(text, detail = '', { error = false, action } = {}) {
  const s = $('#status');
  s.textContent = text;
  s.classList.toggle('error', error);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = action.label; b.onclick = action.run;
    s.append(b);
  }
  $('#status-detail').textContent = detail;
}
function setBar(pct, mode = '') {
  const t = $('#bar-track');
  t.className = 'bar ' + mode;
  $('#bar').style.width = (pct ?? 0) + '%';
}
function setButtons() {
  const off = !!phase || running || !V?.feed;
  $('#play').disabled = off;
  $('#repair').disabled = off;
}
function idleStatus() {
  if (!V.feed) return setStatus(t('無法取得模組包資訊'), t('請檢查網路連線'), { error: true }), setBar(0);
  const offline = V.feedOnline ? '' : t('（離線模式）');
  if (!V.installed) { setStatus(t('尚未安裝'), t('第一次開始遊戲時會下載約 {size}', { size: gb(V.feed.sizeMb + 1000) })); return setBar(0); }
  if (!V.upToDate) { setStatus(t('有新版本 {v}', { v: V.feed.version }), t('目前 {v}・開始遊戲時會自動更新', { v: V.installed })); return setBar(0); }
  setStatus(t('已是最新版本'), V.feed.version + offline);
  setBar(100, 'full');
}

/* ---------- view ---------- */
function render(v) {
  if (v.settings.lang !== LANG) { setLang(v.settings.lang); labels(); pingServer(); }
  V = v;
  $('#lang').value = LANG;
  $('#nav-version').textContent = v.feed?.version || '';
  $('#build').textContent = t('啟動器 {v}', { v: v.launcherVersion }) + (v.installed ? t('・已安裝 {v}', { v: v.installed }) : '');

  renderAccount();
  $('#acct-name').textContent = v.account ? v.account.name : t('尚未登入');
  $('#logout').hidden = !v.account;

  if (v.feed?.server) $('#server-name').textContent = t('{name} 伺服器', { name: v.feed.server.name });
  renderNews(v.feed?.news || []);

  const max = Math.max(4096, Math.min(32768, Math.floor((v.totalMemMb - 2048) / 512) * 512));
  const mem = $('#mem');
  mem.max = max; mem.value = Math.min(v.settings.memoryMb, max);
  $('#mem-out').textContent = gb(mem.value);
  $('#mem-hint').textContent = t('建議 8 GB 以上（這台電腦共 {total}）。分配太多反而可能變慢。', { total: gb(v.totalMemMb) });
  $('#hide-on-launch').checked = v.settings.hideOnLaunch;
  $$('input[name="launcher"]').forEach(r => { r.checked = r.value === v.settings.launcher; });
  $('#ui-sound').checked = v.settings.uiSound;
  $('#auto-update').checked = v.settings.autoUpdate;
  // a field the player is typing in keeps their text
  const put = (el, val) => { if (document.activeElement !== el) el.value = val; };
  put($('#win-w'), v.settings.width || ''); put($('#win-h'), v.settings.height || '');
  $$('input[name="java"]').forEach(r => { r.checked = r.value === (v.settings.javaPath ? 'custom' : 'auto'); });
  $('#java-path').value = v.settings.javaPath;
  $('#data-dir').value = v.dataDir; $('#data-home').hidden = !v.dataMoved;
  put($('#jvm-args'), v.settings.jvmArgs);
  $('#server-addr').placeholder = v.feed?.server?.address || '';
  put($('#server-addr'), v.settings.server);
  $('#auto-join').checked = v.settings.autoJoin;
  renderInstances();
  if (v.account && !$('#c-name').value) $('#c-name').value = v.account.name;

  selfUpdate(v.selfUpdate);
  renderMods();

  if (!phase && !running) idleStatus();
  setButtons();
}

// The sidebar account button; signed in, the avatar is the face of the player's own skin.
let face = null, faceBusy = false;
function renderAccount() {
  const v = V, acc = $('#account');
  acc.classList.toggle('signed-out', !v.account);
  const pic = v.account && face?.name === v.account.name ? `<img src="${face.url}" alt="">` : esc(v.account?.name[0].toUpperCase() || '✦');
  acc.innerHTML = v.account
    ? `<span class="avatar">${pic}</span><span><b>${esc(v.account.name)}</b><small>${t('Microsoft 帳號')}</small></span>`
    : `<span class="avatar">✦</span><span><b>${t('登入 Microsoft')}</b><small>${t('直接啟動需要正版帳號')}</small></span>`;
  if (v.account && face?.name !== v.account.name) loadFace(v.account.name);
}
async function loadFace(name) {
  if (faceBusy) return;
  faceBusy = true;
  try {
    const s = await api.call('skin');
    const img = s.png && await pngImage(s.png), c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    if (img) { g.drawImage(img, 8, 8, 8, 8, 0, 0, 64, 64); g.drawImage(img, 40, 8, 8, 8, 0, 0, 64, 64); } // face, then the hat layer
    face = img ? { name, url: c.toDataURL() } : { name, url: '' };
    if (face.url) renderAccount();
  } catch { face = { name, url: '' }; } finally { faceBusy = false; } // ponytail: no retry; a sign-in or skin change resets it
}

// Launcher update banner. Packaged builds update themselves (download → restart); a build without that,
// or a failed self-update, falls back to the download link.
function selfUpdate(s) {
  const up = V?.launcherUpdate, el = $('#launcher-update');
  el.hidden = !up;
  if (!up) return;
  const v = up.version, get = $('#launcher-update-get');
  get.hidden = !!s && s.state !== 'error';
  $('#launcher-update-text').textContent =
    !s ? t('啟動器有新版本 {v}', { v })
    : s.state === 'download' ? t('正在下載新版啟動器 {v}… {pct}%', { v, pct: s.pct })
    : s.state === 'ready' ? t(running ? '新版啟動器 {v} 已下載，關閉遊戲後會自動更新' : '新版啟動器 {v} 已下載，即將重新啟動', { v })
    : t('啟動器自動更新失敗');
}

/* ---------- changelog (small markdown subset: headings, nested bullets, bold, code) ---------- */
function inline(s) {
  return s.split(/(``.+?``|`[^`]+`)/).map((part, i) => i % 2
    ? `<code>${esc(part.startsWith('``') ? part.slice(2, -2).trim() : part.slice(1, -1))}</code>`
    : esc(part).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|\W)\*(\S.*?)\*(?=\W|$)/g, '$1<em>$2</em>')).join('');
}
function md(src) {
  const out = [];
  const stack = []; // open <ul> indents
  let para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const closeLists = (to = -1) => { while (stack.length && stack[stack.length - 1] > to) { out.push('</li></ul>'); stack.pop(); } };
  for (const line of src.replace(/\r/g, '').split('\n')) {
    const h = line.match(/^(#{1,3})\s+(.*)/);
    const li = line.match(/^(\s*)[-*]\s+(.*)/);
    if (h) { flushPara(); closeLists(); out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`); }
    else if (li) {
      flushPara();
      const ind = li[1].length;
      if (!stack.length || ind > stack[stack.length - 1]) { out.push('<ul><li>'); stack.push(ind); }
      else { closeLists(ind); out.push('</li><li>'); }
      out.push(inline(li[2]));
    } else if (!line.trim()) { flushPara(); }
    else if (stack.length && /^\s+/.test(line)) out.push(' ' + inline(line.trim()));
    else { closeLists(); para.push(line.trim()); }
  }
  flushPara(); closeLists();
  return out.join('');
}
// Folders: series (3.1 / 3.0 / 3.0 beta) > version > changelog. A version's text is only rendered when its folder
// opens, and the list only rebuilds when the news or the language changes (render() runs on every view update).
let newsKey = '', NEWS = [];
const series = title => { const m = /^v?(\d+\.\d+)/.exec(title || ''); return m ? m[1] + (/_b/.test(title) ? ' ' + t('測試版') : '') : t('其他'); };
function renderNews(news) {
  const key = LANG + '|' + news.map(n => n.title + n.date + (n.markdown || '').length).join();
  if (key === newsKey) return;
  newsKey = key; NEWS = news;
  if (!news.length) { $('#news').innerHTML = `<p>${t('目前沒有更新日誌。')}</p>`; return; }
  const groups = [];
  news.forEach((n, i) => { const g = series(n.title); (groups.at(-1)?.name === g ? groups.at(-1) : groups[groups.push({ name: g, items: [] }) - 1]).items.push(i); });
  $('#news').innerHTML = groups.map((g, gi) => `<details class="series"${gi ? '' : ' open'}><summary><b>${esc(g.name)}</b><em>${t('{n} 個版本', { n: g.items.length })}</em></summary>${
    g.items.map(i => `<details class="entry" data-i="${i}"><summary><b>${esc(news[i].title)}</b><span class="date">${esc(news[i].date || '')}</span></summary><div class="body"></div></details>`).join('')}</details>`).join('');
  const first = $('#news details.entry');
  if (first) first.open = true;
}
$('#news').addEventListener('toggle', e => {
  const d = e.target;
  if (!d.open || !d.matches('details.entry')) return;
  const body = d.querySelector('.body'), n = NEWS[d.dataset.i];
  if (n && !body.childElementCount) body.innerHTML = md(n.i18n?.[LANG] || n.markdown || '');
}, true);

/* ---------- our own mods (mods.js), each with the version the pack carries ---------- */
let modsKey = '';
function renderMods() {
  const jars = V?.mods || [], key = LANG + '|' + jars.join();
  if (key === modsKey) return; // re-rendering would replay the cards' rise animation on every settings change
  modsKey = key;
  const lang = Math.max(0, ['zh-Hant', 'zh-Hans', 'en'].indexOf(LANG));
  $('#mod-grid').innerHTML = MODS.map(m => {
    const jar = jars.find(j => j.startsWith(m.jar)), ver = jar ? jar.slice(m.jar.length).replace(/\.jar$/, '') : '';
    return `<button type="button" class="link-card mod" data-link="https://www.curseforge.com/minecraft/mc-mods/${m.id}"><b>${esc(m.name)}</b>${ver ? `<em>${esc(ver)}</em>` : ''}<span>${esc(m.d[lang])}</span></button>`;
  }).join('');
  $$('.link-card.mod').forEach((b, i) => b.style.setProperty('--i', i));
}
$('#mod-grid').addEventListener('click', e => { const b = e.target.closest('[data-link]'); if (b) api.call('link', b.dataset.link); });

/* ---------- navigation ---------- */
// the crimson mark follows the current nav item when the sidebar reflows (window resize, late font load)
const placeMark = () => { const cur = document.querySelector('.nav button[aria-current="page"]'), mark = document.querySelector('.nav-mark'); if (cur && mark) { mark.style.height = cur.offsetHeight + 'px'; mark.style.transform = `translateY(${cur.offsetTop}px)`; } };
addEventListener('resize', placeMark);
document.fonts.ready.then(placeMark);
function go(view) {
  for (const b of $$('.nav button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const cur = $(`.nav button[data-view="${view}"]`), mark = $('.nav-mark');
  mark.hidden = !cur; // the account page has no nav entry
  if (cur) { mark.style.height = cur.offsetHeight + 'px'; mark.style.transform = `translateY(${cur.offsetTop}px)`; }
  for (const id of ['home', 'gallery', 'community', 'notes', 'manage', 'settings', 'account']) $('#view-' + id).hidden = id !== view;
  if (view === 'manage') { renderInstances(); loadMods(); loadLogs(); }
  if (view === 'settings') loadGameOptions();
  if (view === 'account') loadSkin();
  if (view !== 'gallery') $('#reel').pause();
  // HUD-less combat clips loop silently while the gallery is open (posters only under reduced motion).
  const loop = view === 'gallery' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const v of $$('#clips video')) loop ? v.play().catch(() => {}) : v.pause();
  clearInterval(commentTimer);
  if (view === 'community') { loadComments(); commentTimer = setInterval(() => { if (!document.hidden) loadComments(); }, 20000); }
}

/* ---------- community: links + a comment wall backed by a Google Form and its response sheet (feed.launcher.comments) ---------- */
let commentTimer, lastPost = 0;
async function loadComments() {
  const list = await api.call('comments').catch(() => undefined);
  const box = $('#comments');
  $('#comment-form').hidden = list === null;
  if (list === null) return void (box.innerHTML = `<li class="empty">${t('留言板即將開放。')}</li>`);
  if (!list) return void (box.dataset.loaded || (box.innerHTML = `<li class="empty">${t('無法讀取留言，請檢查網路連線。')}</li>`));
  box.dataset.loaded = 1;
  box.innerHTML = list.length
    ? list.map(c => `<li><p class="c-head"><b>${esc(c.name)}</b><time>${esc(c.at)}</time></p><p class="c-text">${esc(c.text)}</p></li>`).join('')
    : `<li class="empty">${t('還沒有留言，來當第一個吧。')}</li>`;
}
$('#comment-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (Date.now() - lastPost < 60000) return toast(t('每分鐘只能留言一次。'), true);
  const b = $('#comment-send');
  b.disabled = true;
  try {
    await api.call('comment', { name: $('#c-name').value, text: $('#c-text').value });
    lastPost = Date.now();
    $('#c-text').value = '';
    toast(t('留言已送出'));
    setTimeout(loadComments, 1500);
  } catch (err) { toast(errText(err), true); }
  b.disabled = false;
});
$$('[data-link]').forEach(b => b.addEventListener('click', () => api.call('link', b.dataset.link)));
// Nav spacing shrinks on short windows, so the sliding block re-measures its button.
addEventListener('resize', () => {
  const cur = $('.nav button[aria-current="page"]'), mark = $('.nav-mark');
  if (cur) { mark.style.height = cur.offsetHeight + 'px'; mark.style.transform = `translateY(${cur.offsetTop}px)`; }
});
document.addEventListener('click', e => {
  const v = e.target.closest('[data-view]');
  if (v) go(v.dataset.view);
});

/* ---------- background art ---------- */
let slide = 0, front = 0, timer;
const layers = $$('div.bg-img'), bgReel = $('#bg-reel');
const slideMs = a => (a.video ? 30000 : 9000);
function show(i) {
  slide = (i + ART.length) % ART.length;
  const a = ART[slide];
  if (a.video) {
    bgReel.currentTime = 0;
    bgReel.play().catch(() => {});
    bgReel.classList.add('on');
  } else {
    const el = layers[1 - front];
    el.style.transition = 'none';
    el.classList.remove('on');
    el.style.backgroundImage = `url("../img/art/${a.src}")`;
    el.style.backgroundPosition = a.pos;
    void el.offsetWidth;
    el.style.transition = '';
    el.classList.add('on');
    front = 1 - front;
    bgReel.classList.remove('on');
    setTimeout(() => bgReel.classList.contains('on') || bgReel.pause(), 1700);
  }
  layers[a.video ? front : 1 - front].classList.remove('on');
  $$('#slides button').forEach((b, k) => b.setAttribute('aria-current', String(k === slide)));
  clearTimeout(timer);
  timer = setTimeout(() => show(slide + 1), slideMs(a));
}
$('#slides').innerHTML = ART.map(() => '<button type="button"></button>').join('');
$$('#slides button').forEach((b, i) => { b.style.setProperty('--dur', slideMs(ART[i]) + 'ms'); b.addEventListener('click', () => show(i)); });
ART.forEach(a => { if (a.src) new Image().src = `../img/art/${a.src}`; });

// The art drifts a few pixels against the mouse (.bg is oversized by 16 px so no edge shows).
$('.main').addEventListener('mousemove', e => {
  const r = e.currentTarget.getBoundingClientRect(), bg = $('.bg');
  bg.style.setProperty('--px', ((e.clientX - r.left) / r.width - 0.5) * -14 + 'px');
  bg.style.setProperty('--py', ((e.clientY - r.top) / r.height - 0.5) * -10 + 'px');
});

/* ---------- embers: flat pixel sparks drifting up over the art, and a burst from the play buttons ---------- */
const embers = (() => {
  const cv = $('#embers'), g = cv.getContext('2d');
  const COLORS = ['#e8743b', '#f2a65a', '#b3322d', '#ffd27a'];
  let parts = [], W = 0, H = 0, dpr = 1;
  const fit = () => { dpr = devicePixelRatio || 1; W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; };
  addEventListener('resize', fit); fit();
  const add = (x, y, burst) => {
    const a = burst ? Math.random() * Math.PI * 2 : -Math.PI / 2 + (Math.random() - 0.5) * 0.5;
    const v = burst ? 1.5 + Math.random() * 4.5 : 0.35 + Math.random() * 0.8;
    parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: 3 + Math.floor(Math.random() * 4), t: 0,
      life: burst ? 45 + Math.random() * 45 : 300 + Math.random() * 300, c: COLORS[Math.floor(Math.random() * 4)], w: Math.random() * 6.3, burst });
  };
  const frame = () => {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (parts.length < 85 && Math.random() < 0.45) add(Math.random() * W, H + 8, false);
    parts = parts.filter(p => p.t < p.life && p.y > -10);
    for (const p of parts) {
      p.t++;
      if (p.burst) { p.vx *= 0.94; p.vy = p.vy * 0.94 - 0.04; }
      p.x += p.vx + Math.sin(p.t / 40 + p.w) * 0.25; p.y += p.vy;
      const k = p.t / p.life;
      g.globalAlpha = Math.min(1, k * 8, (1 - k) * 2) * 0.9;
      g.fillStyle = p.c;
      g.save(); g.translate(p.x, p.y); g.rotate(Math.PI / 4 + p.t * 0.01); g.fillRect(-p.s / 2, -p.s / 2, p.s, p.s); g.restore();
    }
    if (running) requestAnimationFrame(frame); else looping = false;
  };
  // ponytail: idle = window unfocused; the canvas, videos, slide timer and CSS loops all stop (they burned ~2 cores while the game ran).
  let running = !matchMedia('(prefers-reduced-motion: reduce)').matches, looping = false;
  const start = () => { if (running && !looping) { looping = true; requestAnimationFrame(frame); } };
  start();
  return {
    run(on) { running = on && !matchMedia('(prefers-reduced-motion: reduce)').matches; start(); },
    burst(el) {
      const r = el.getBoundingClientRect(), c = cv.getBoundingClientRect();
      for (let i = 0; i < 60; i++) add(r.left + r.width * (0.2 + Math.random() * 0.6) - c.left, r.top + r.height / 2 - c.top, true);
    },
  };
})();

/* ---------- gameplay screenshots ---------- */
// The user's own v3.0 play: 01-11 from Savaru IV - Kohtalon Mies/screenshots (2026-11-05..09),
// 12-19 combat frames from the 11-01/11-05/11-09 reels. No captions by request.
const SHOTS = 19;
const shotSrc = i => `../img/shots/${String(i + 1).padStart(2, '0')}.jpg`;
let shot = 0;
function showShot(i) {
  shot = (i + SHOTS) % SHOTS;
  $('#viewer-img').src = shotSrc(shot);
  $('#viewer-cap').textContent = `${shot + 1} / ${SHOTS}`;
  $('#viewer-img').animate([{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
}
$('#shots').innerHTML = Array.from({ length: SHOTS }, (_, i) => `<button type="button" class="shot" data-shot="${i}"><img src="${shotSrc(i)}" alt="" loading="lazy" decoding="async"></button>`).join('');
// Labels of the generated slide and screenshot buttons, redone on every language change.
function labels() {
  $$('#slides button').forEach((b, i) => b.setAttribute('aria-label', t('背景 {n}', { n: i + 1 })));
  $$('.shot').forEach((b, i) => b.setAttribute('aria-label', t('遊戲截圖 {n}', { n: i + 1 })));
}
labels();
$$('.shot').forEach((b, i) => b.style.setProperty('--i', i));
$('#shots').addEventListener('click', e => { const b = e.target.closest('.shot'); if (b) { showShot(+b.dataset.shot); $('#viewer').showModal(); } });
$('#viewer-prev').addEventListener('click', () => showShot(shot - 1));
$('#viewer-next').addEventListener('click', () => showShot(shot + 1));
$('#viewer-close').addEventListener('click', () => $('#viewer').close());
$('#viewer').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#viewer').addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { sfx('click'); showShot(shot + (e.key === 'ArrowLeft' ? -1 : 1)); }
});

/* ---------- interface sounds: synthesized with Web Audio, no sound files ---------- */
let ac, master, noiseBuf;
function sfx(name) {
  if (!V?.settings?.uiSound) return;
  if (!ac) {
    ac = new AudioContext();
    master = ac.createGain(); master.gain.value = 0.55; master.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ac.currentTime;
  const env = (node, vol, dur, at) => {
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t + at);
    g.gain.exponentialRampToValueAtTime(vol, t + at + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + at + dur);
    node.connect(g).connect(master);
  };
  const osc = (type, f0, f1, vol, dur, at = 0) => {
    const o = ac.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t + at); o.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
    env(o, vol, dur, at); o.start(t + at); o.stop(t + at + dur + 0.05);
  };
  const hiss = (vol, dur, f0, f1 = f0, q = 1, at = 0) => {
    const b = ac.createBufferSource(); b.buffer = noiseBuf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t + at); f.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
    b.connect(f); env(f, vol, dur, at); b.start(t + at); b.stop(t + at + dur + 0.05);
  };
  switch (name) {
    case 'hover': hiss(0.05, 0.045, 4200, 4200, 2.5); break;
    case 'click': osc('triangle', 520, 190, 0.16, 0.09); hiss(0.07, 0.03, 2600); break;
    case 'page': hiss(0.09, 0.22, 700, 3200, 0.8); osc('sine', 330, 495, 0.03, 0.18); break;
    case 'open': hiss(0.07, 0.2, 3000, 800, 0.9); osc('sine', 660, 990, 0.04, 0.16); break;
    case 'play': // an ember catching: low drone, struck bell, rising air
      osc('sine', 98, 96, 0.2, 1.7); osc('sine', 147, 145, 0.1, 1.5, 0.04);
      osc('sine', 784, 784, 0.07, 1.3, 0.06); osc('sine', 2164, 2164, 0.025, 0.7, 0.06);
      hiss(0.08, 0.7, 350, 5200, 0.6); break;
    case 'ok': osc('sine', 880, 880, 0.08, 0.32); osc('sine', 1320, 1320, 0.07, 0.5, 0.08); break;
    case 'error': osc('triangle', 180, 110, 0.18, 0.26); osc('triangle', 190, 112, 0.1, 0.26, 0.07); break;
  }
}
let hovered = null;
document.addEventListener('mouseover', e => {
  const b = e.target.closest('button, .check');
  if (b !== hovered) { hovered = b; if (b && !b.disabled) sfx('hover'); }
});
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.id === 'play') embers.burst(b);
  sfx(b.id === 'play' ? 'play' : b.classList.contains('shot') ? 'open' : b.dataset.view ? 'page' : 'click');
}, true);
document.addEventListener('change', e => { if (e.target.type === 'checkbox') sfx('click'); });

/* ---------- actions ---------- */
async function start() {
  if (phase || running) return;
  $('#reel').pause();
  try {
    const v = await api.call('play');
    render(v);
    phase = null;
    if (v.official) {
      sfx('ok');
      setStatus(t('已開啟官方 Minecraft 啟動器'), t('在官方啟動器登入，選「Savaru IV - Kohtalon Mies」後按「遊玩」'));
      setBar(100, 'full');
      setButtons();
    }
  } catch (e) {
    phase = null;
    if (e.message === 'login_required') { pendingPlay = true; idleStatus(); setButtons(); return openLogin(); }
    if (e.message === 'no_official_launcher') {
      failed(e);
      return setStatus(errText(e), '', { error: true, action: { label: t('下載'), run: () => api.call('link', 'https://www.minecraft.net/download') } });
    }
    failed(e);
  }
}
function failed(e) {
  sfx('error');
  setStatus(errText(e), '', { error: true });
  setBar(0);
  setButtons();
}
$('#play').addEventListener('click', () => start());

$('#repair').addEventListener('click', async () => {
  if (phase || running) return;
  try { render(await api.call('install', { repair: true })); phase = null; idleStatus(); toast(t('檢查完成，遊戲檔案都正確。')); }
  catch (e) { phase = null; failed(e); }
});

let speed = { t: 0, b: 0, v: 0 };
api.on('progress', p => {
  phase = p.phase === 'done' ? null : p.phase;
  setButtons();
  switch (p.phase) {
    case 'plan': setStatus(t('讀取版本資訊…')); setBar(0, 'indeterminate'); break;
    case 'verify': setStatus(t('檢查遊戲檔案…')); setBar(0, 'indeterminate'); speed = { t: 0, b: 0, v: 0 }; break;
    case 'download': {
      if (!p.filesTotal) break;
      const now = performance.now();
      if (speed.t && now - speed.t > 400) { const inst = (p.done - speed.b) / ((now - speed.t) / 1000); speed.v = speed.v ? speed.v * 0.7 + inst * 0.3 : inst; speed.t = now; speed.b = p.done; }
      if (!speed.t) { speed.t = now; speed.b = p.done; }
      const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : (p.files / p.filesTotal) * 100;
      setStatus(t('下載中 {pct}%', { pct: Math.floor(pct) }), t('{files} / {total} 個檔案・{done} / {size}', { files: num(p.files), total: num(p.filesTotal), done: mb(Math.min(p.done, p.total)), size: mb(p.total) }) + (speed.v ? ` · ${mb(speed.v)}/s` : ''));
      setBar(pct);
      break;
    }
    case 'move': { const pct = p.total ? (p.done / p.total) * 100 : 100; setStatus(t('搬移遊戲資料中 {pct}%', { pct: Math.floor(pct) }), t('{done} / {size}，請不要關閉啟動器', { done: mb(p.done), size: mb(p.total) })); setBar(pct); break; }
    case 'extract': setStatus(t('安裝模組包設定…')); setBar(100, 'indeterminate'); break;
    case 'launch': setStatus(t('啟動遊戲中…'), t('第一次啟動約需一到兩分鐘')); setBar(100, 'indeterminate'); break;
    case 'done': setBar(100); break;
  }
});

api.on('game', g => {
  running = g.running;
  if (g.running) { setStatus(t('遊戲執行中'), t('關閉遊戲後會回到這裡')); setBar(100, 'full'); }
  else if (g.error) failed(new Error(g.error));
  else if (g.code) { setStatus(t('遊戲異常結束（代碼 {code}）', { code: g.code }), '', { error: true, action: { label: t('紀錄檔與回報'), run: () => go('manage') } }); setBar(0); }
  else idleStatus();
  setButtons();
  selfUpdate(V?.selfUpdate);
});
// Background pack update (setting): its progress shows like Play's; at the end the page takes the new state.
api.on('auto-update', r => {
  phase = null;
  render(r.view);
  if (r.ok) toast(t('已自動更新到 {v}', { v: r.view.installed }));
  else if (r.error !== 'busy') failed(new Error(r.error));
});
api.on('self-update', s => { if (V) V.selfUpdate = s; selfUpdate(s); });
// The feed changed (checked every minute): new pack / launcher version, server, changelog.
api.on('feed', v => { if (!phase && !running) render(v); pingServer(); });

/* ---------- login ---------- */
async function openLogin() {
  const m = $('#login');
  m.hidden = false;
  const msg = $('#login-msg'), body = $('#login-body');
  if (!V.loginConfigured) { msg.textContent = t(ERR.login_not_configured); msg.hidden = false; body.hidden = true; return; }
  msg.hidden = true; body.hidden = false;
  $('#login-code').textContent = '· · · · · · · ·';
  $('#login-wait').textContent = t('正在取得登入代碼…');
  $('.wait .spin').hidden = false;
  try {
    const v = await api.call('login');
    m.hidden = true;
    render(v);
    toast(t('已登入：{name}', { name: v.account.name }));
    if (pendingPlay) { pendingPlay = false; start(); }
  } catch (e) {
    if (e.message === 'cancelled') return;
    $('#login-wait').textContent = errText(e);
    $('.wait .spin').hidden = true;
  }
}
api.on('login-code', d => {
  $('#login-code').textContent = d.code;
  $('#login-wait').textContent = t('等待你在瀏覽器完成登入…');
  loginUri = d.uri;
});
$('#login-open').addEventListener('click', () => api.call('link', loginUri || 'https://www.microsoft.com/link'));
$('#login-copy').addEventListener('click', async () => { await api.call('copy', $('#login-code').textContent); toast(t('已複製登入代碼')); });
$('#login-cancel').addEventListener('click', () => { api.call('login-cancel'); $('#login').hidden = true; pendingPlay = false; });
$('#account').addEventListener('click', () => (V.account ? go('account') : openLogin()));
$('#acct-login').addEventListener('click', () => openLogin());
$('#logout').addEventListener('click', async () => { render(await api.call('logout')); toast(t('已登出')); if (!$('#view-account').hidden) loadSkin(); });

/* ---------- settings ---------- */
$('#lang').addEventListener('change', async e => render(await api.call('settings', { lang: e.target.value })));
$('#mem').addEventListener('input', e => { $('#mem-out').textContent = gb(e.target.value); });
$('#mem').addEventListener('change', async e => render(await api.call('settings', { memoryMb: Number(e.target.value) })));
$('#hide-on-launch').addEventListener('change', async e => render(await api.call('settings', { hideOnLaunch: e.target.checked })));
$$('input[name="launcher"]').forEach(r => r.addEventListener('change', async e => render(await api.call('settings', { launcher: e.target.value }))));
$('#ui-sound').addEventListener('change', async e => render(await api.call('settings', { uiSound: e.target.checked })));
$('#auto-update').addEventListener('change', async e => render(await api.call('settings', { autoUpdate: e.target.checked })));
$$('[data-open]').forEach(b => b.addEventListener('click', () => api.call('open', b.dataset.open)));
$$('[data-win]').forEach(b => b.addEventListener('click', () => api.call('win', b.dataset.win)));
// 工具 on the home page: closes after a pick or a click elsewhere; 紀錄檔與回報 opens that folder in 實例與模組.
$('#quick').addEventListener('click', e => { if (e.target.closest('.quick-menu button')) $('#quick').open = false; });
document.addEventListener('click', e => { if (!e.target.closest('#quick')) $('#quick').open = false; });
$('#quick-logs').addEventListener('click', () => {
  go('manage');
  const f = [...$$('#view-manage details.fold')].find(d => d.querySelector('#log-file'));
  if (f) f.open = true; // ponytail: no scrollIntoView, it also scrolls the overflow-hidden layout and blanks the window
});
$('#check-update').addEventListener('click', async e => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    const v = await api.call('refresh');
    if (!phase && !running) render(v);
    if (!v.feedOnline) toast(t('無法連線檢查更新，請檢查網路。'), true);
    else if (v.launcherUpdate) toast(t('有新版啟動器 {v}，正在下載，完成後會自動重新開啟。', { v: v.launcherUpdate.version }));
    else if (v.installed && !v.upToDate) toast(t('模組包有新版本 {v}，按「開始遊戲」就會更新。', { v: v.feed.version }));
    else toast(t('啟動器和模組包都是最新版本。'));
  } catch (err) { toast(errText(err), true); } finally { b.disabled = false; }
});
const setting = async (c, el) => {
  const v = await api.call('settings', c);
  render(v);
  if (el && el.value.trim() !== String(v.settings[Object.keys(c)[0]] || '')) { toast(t(ERR.bad_option), true); el.value = v.settings[Object.keys(c)[0]] || ''; }
};
$('#win-w').addEventListener('change', e => setting({ width: Number(e.target.value) || 0 }, e.target));
$('#win-h').addEventListener('change', e => setting({ height: Number(e.target.value) || 0 }, e.target));
$('#win-auto').addEventListener('click', () => setting({ width: 0, height: 0 }));
$$('input[name="java"]').forEach(r => r.addEventListener('change', async e => {
  if (e.target.value === 'auto') return setting({ javaPath: '' });
  render(await api.call('pick-java'));
}));
$('#java-pick').addEventListener('click', async () => render(await api.call('pick-java')));
const moveData = async c => {
  if (phase || running) return;
  try { const v = await api.call('data-move', c); if (v) render(v); } catch (e) { phase = null; failed(e); toast(errText(e), true); }
};
$('#data-move').addEventListener('click', () => moveData());
$('#data-home').addEventListener('click', () => moveData({ home: true }));
$('#jvm-args').addEventListener('change', e => setting({ jvmArgs: e.target.value }));
$('#server-addr').addEventListener('change', e => setting({ server: e.target.value.trim() }, e.target));
$('#auto-join').addEventListener('change', e => setting({ autoJoin: e.target.checked }));

/* ---------- instances, mods, logs (實例與模組 page) ---------- */
function renderInstances() {
  const s = V?.settings;
  if (!s) return;
  $('#inst').innerHTML = [{ id: '', name: t('主要實例') }, ...s.instances].map(i => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
  $('#inst').value = s.instance;
  $('#inst-del').disabled = !s.instance;
}
$('#inst').addEventListener('change', async e => {
  try { render(await api.call('settings', { instance: e.target.value })); toast(t('已切換到「{name}」', { name: e.target.selectedOptions[0].textContent })); } catch (err) { toast(errText(err), true); }
  if (!$('#view-manage').hidden) { loadMods(); loadLogs(); }
  if (!$('#view-settings').hidden) loadGameOptions();
});
$('#inst-add').addEventListener('click', () => { $('#inst-form').hidden = false; $('#inst-name').focus(); });
$('#inst-cancel').addEventListener('click', () => { $('#inst-form').hidden = true; });
$('#inst-form').addEventListener('submit', async e => {
  e.preventDefault();
  try { render(await api.call('instance-add', $('#inst-name').value)); $('#inst-form').hidden = true; $('#inst-name').value = ''; toast(t('已建立實例，按「開始遊戲」會把模組包安裝進去。')); loadMods(); loadLogs(); }
  catch (err) { toast(errText(err), true); }
});
$('#inst-del').addEventListener('click', async () => {
  const cur = V.settings.instances.find(i => i.id === V.settings.instance);
  if (!cur || !confirm(t('刪除實例「{name}」？整個資料夾（包括存檔）會移到資源回收筒。', { name: cur.name }))) return;
  try { render(await api.call('instance-del', cur.id)); toast(t('已刪除實例')); loadMods(); loadLogs(); } catch (err) { toast(errText(err), true); }
});

let MODLIST = null;
async function loadMods() {
  try { MODLIST = await api.call('mods'); } catch (e) { MODLIST = null; $('#mod-list').innerHTML = ''; $('#mods-note').textContent = errText(e); return; }
  renderModList();
}
function renderModList() {
  if (!MODLIST) return;
  const q = $('#mods-filter').value.trim().toLowerCase(), all = MODLIST.list;
  const list = all.filter(m => !q || `${m.name} ${m.file} ${m.id}`.toLowerCase().includes(q));
  $('#mods-note').textContent = !all.length ? t('安裝模組包後（第一次按「開始遊戲」）就會出現在這裡。')
    : t('共 {n} 個模組，已關閉 {off} 個。', { n: num(all.length), off: num(all.filter(m => !m.on).length) }) + (MODLIST.running ? ' ' + t('遊戲執行中，關閉遊戲後才能切換。') : '');
  $('#mod-list').innerHTML = list.map(m => `<label class="mod-row${m.on ? '' : ' off'}"><input type="checkbox" data-mod="${esc(m.file)}" ${m.on ? 'checked' : ''} ${MODLIST.running ? 'disabled' : ''}>`
    + `<span><b>${esc(m.name || m.file)}</b>${m.version ? `<em>${esc(m.version)}</em>` : ''}<small>${esc(m.file)}${m.pack ? '' : ' · ' + esc(t('自行加入'))}</small></span></label>`).join('')
    || (all.length ? `<p class="hint">${t('沒有符合的模組。')}</p>` : '');
}
$('#mods-filter').addEventListener('input', renderModList);
$('#mod-list').addEventListener('change', async e => {
  const c = e.target.closest('[data-mod]');
  if (!c) return;
  try { MODLIST = await api.call('mod-toggle', { file: c.dataset.mod, on: c.checked }); renderModList(); } catch (err) { c.checked = !c.checked; toast(errText(err), true); }
});

async function loadLogs() {
  const files = await api.call('logs').catch(() => []), sel = $('#log-file'), keep = sel.value;
  sel.innerHTML = files.map(f => `<option value="${esc(f.rel)}">${esc(f.label)} · ${new Date(f.at).toLocaleString(LANG === 'en' ? 'en' : 'zh-TW', { dateStyle: 'short', timeStyle: 'short' })}</option>`).join('');
  if (files.some(f => f.rel === keep)) sel.value = keep;
  $('#log-upload').disabled = !files.length;
  showLog();
}
async function showLog() {
  const rel = $('#log-file').value, box = $('#log-view');
  if (!rel) return void (box.textContent = t('還沒有紀錄檔。'));
  try { const r = await api.call('log-read', rel); box.textContent = (r.cut ? '…\n' : '') + r.text; box.scrollTop = box.scrollHeight; } catch (e) { box.textContent = errText(e); }
}
$('#log-file').addEventListener('change', showLog);
$('#log-upload').addEventListener('click', async e => {
  const b = e.currentTarget, rel = $('#log-file').value;
  if (!rel) return;
  b.disabled = true;
  try { const url = await api.call('log-upload', rel); toast(t('已上傳，連結已複製：{url}', { url })); } catch (err) { toast(errText(err), true); } finally { b.disabled = false; }
});

$('#launcher-update-get').addEventListener('click', () => V.launcherUpdate?.url && api.call('link', V.launcherUpdate.url));

/* ---------- server status: every 15 s, every 5 s while it does not answer ---------- */
let pingTimer;
async function pingServer() {
  clearTimeout(pingTimer);
  const r = document.hidden ? undefined : await api.call('ping').catch(() => null);
  if (r !== undefined) {
    const el = $('#server');
    el.classList.toggle('online', !!r);
    el.classList.toggle('offline', !r);
    $('#server-line').textContent = r ? t('{online} / {max} 人在線・{ms} ms', r) : t('目前無法連線');
  }
  pingTimer = setTimeout(pingServer, r ? 15000 : 5000);
}

/* ---------- game settings: volume, video and the two key presets (WASD, Click to Move), written into the game's files ---------- */
let GO = null, keyTab = null, capturing = null;
const nm = k => GO?.names?.[k]?.name;
// Option rows: [options.txt key, label key, min, max, step, value -> slider, slider -> value, slider -> text]
const pct = v => Math.round(v) + '%';
const SOUND = ['master', 'music', 'record', 'weather', 'block', 'hostile', 'neutral', 'player', 'ambient', 'voice']
  .map(c => ['soundCategory_' + c, 'soundCategory.' + c, 0, 100, 1, s => Math.round(s * 100), v => String(v / 100), pct]);
const VIDEO = [
  ['renderDistance', 'options.renderDistance', 2, 32, 1, Number, String, v => v],
  ['simulationDistance', 'options.simulationDistance', 5, 32, 1, Number, String, v => v],
  ['maxFps', 'options.framerateLimit', 10, 260, 10, Number, String, v => (v >= 260 ? nm('options.framerate.unlimited') || '∞' : v)],
  ['guiScale', 'options.guiScale', 0, 6, 1, Number, String, v => (v == 0 ? nm('options.guiScale.auto') || t('自動') : v)],
  ['fov', 'options.fov', 30, 110, 1, s => Math.round(70 + 40 * s), v => String((v - 70) / 40), v => v],
  ['gamma', 'options.gamma', 0, 100, 1, s => Math.round(s * 100), v => String(v / 100), pct],
  ['fovEffectScale', 'options.fovEffectScale', 0, 100, 1, s => Math.round(s * 100), v => String(v / 100), pct],
  ['screenEffectScale', 'options.screenEffectScale', 0, 100, 1, s => Math.round(s * 100), v => String(v / 100), pct],
  ['entityDistanceScaling', 'options.entityDistanceScaling', 50, 500, 25, s => Math.round(s * 100), v => String(v / 100), pct],
  ['particles', 'options.particles', 0, 2, 1, Number, String, v => nm('options.particles.' + ['all', 'decreased', 'minimal'][v]) || v],
  ['biomeBlendRadius', 'options.biomeBlendRadius', 0, 7, 1, Number, String, v => (v == 0 ? nm('options.off') || 'OFF' : `${2 * v + 1}x${2 * v + 1}`)],
  ['mipmapLevels', 'options.mipmapLevels', 0, 4, 1, Number, String, v => (v == 0 ? nm('options.off') || 'OFF' : v)],
];
const CONTROL = [
  ['mouseSensitivity', 'options.sensitivity', 0, 200, 1, s => Math.round(s * 200), v => String(v / 200), pct],
  ['damageTiltStrength', 'options.damageTiltStrength', 0, 100, 1, s => Math.round(s * 100), v => String(v / 100), pct],
];
// Checkboxes: [options.txt key, label keys (joined with ：)]
const VIDEO_CHECKS = [['fullscreen', ['options.fullscreen']], ['enableVsync', ['options.vsync']], ['ao', ['options.ao']], ['entityShadows', ['options.entityShadows']], ['bobView', ['options.viewBobbing']]];
const CONTROL_CHECKS = [['toggleCrouch', ['key.sneak', 'options.key.toggle']], ['toggleSprint', ['key.sprint', 'options.key.toggle']], ['invertYMouse', ['options.invertMouse']]];
const checks = (box, list) => box.insertAdjacentHTML('beforeend', list.filter(([k]) => k in GO.options).map(([k, labels]) =>
  `<label class="check"><input type="checkbox" data-opt="${k}" ${GO.options[k] === 'true' ? 'checked' : ''} ${GO.running ? 'disabled' : ''}><span>${esc(labels.map(l => nm(l) || l).join('：'))}</span></label>`).join(''));
// The game's own key names: KeyboardEvent.code -> key.keyboard.<name>
const CODES = { Space: 'space', Enter: 'enter', Tab: 'tab', Backspace: 'backspace', CapsLock: 'caps.lock', ShiftLeft: 'left.shift', ShiftRight: 'right.shift',
  ControlLeft: 'left.control', ControlRight: 'right.control', AltLeft: 'left.alt', AltRight: 'right.alt', MetaLeft: 'left.win', MetaRight: 'right.win',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Insert: 'insert', Delete: 'delete', Home: 'home', End: 'end', PageUp: 'page.up', PageDown: 'page.down',
  Minus: 'minus', Equal: 'equal', BracketLeft: 'left.bracket', BracketRight: 'right.bracket', Backslash: 'backslash', Semicolon: 'semicolon', Quote: 'apostrophe',
  Backquote: 'grave.accent', Comma: 'comma', Period: 'period', Slash: 'slash', NumpadAdd: 'keypad.add', NumpadSubtract: 'keypad.subtract', NumpadMultiply: 'keypad.multiply',
  NumpadDivide: 'keypad.divide', NumpadDecimal: 'keypad.decimal', NumpadEnter: 'keypad.enter', NumpadEqual: 'keypad.equal', PrintScreen: 'print.screen',
  ScrollLock: 'scroll.lock', Pause: 'pause', NumLock: 'num.lock', ContextMenu: 'menu', IntlBackslash: 'world.1' };
const codeKey = c => { const m = c.match(/^Key([A-Z])$|^Digit(\d)$|^(F\d{1,2})$|^Numpad(\d)$/); return m ? 'key.keyboard.' + (m[1] ? m[1].toLowerCase() : m[2] ?? (m[3] ? m[3].toLowerCase() : 'keypad.' + m[4])) : CODES[c] && 'key.keyboard.' + CODES[c]; };
const keyLabel = k => (!k || k === 'key.keyboard.unknown' ? t('無') : nm(k) || k.replace(/^key\.(keyboard|mouse)\./, '').replace(/\./g, ' ').toUpperCase());

async function loadGameOptions() {
  const note = $('#go-note');
  note.hidden = false; note.textContent = t('讀取中…');
  try { GO = await api.call('game-options'); } catch (e) { note.textContent = errText(e); $('#go-body').hidden = true; return; }
  if (!GO.installed) { note.textContent = t('安裝模組包後（第一次按「開始遊戲」）就能在這裡調整遊戲設定。'); $('#go-body').hidden = true; return; }
  note.hidden = !GO.running;
  note.textContent = t('遊戲執行中，關閉遊戲後才能修改（遊戲關閉時會覆寫設定檔）。');
  $('#go-body').hidden = false;
  if (!GO.presets.some(p => p.name === keyTab)) keyTab = (GO.presets.find(p => p.active) || GO.presets[0])?.name ?? null;
  renderGameOptions();
}
function optRows(box, rows) {
  box.innerHTML = rows.filter(r => r[0] in GO.options).map(([k, label, min, max, step, toS, , txt]) => {
    const v = toS(Number(GO.options[k])), d = k in GO.defaults ? toS(Number(GO.defaults[k])) : v;
    return `<label class="opt"><span>${esc(nm(label) || k)}</span><input type="range" data-opt="${k}" min="${min}" max="${max}" step="${step}" value="${v}" ${GO.running ? 'disabled' : ''}>`
      + `<output>${esc(txt(v))}</output><button type="button" class="reset" data-reset="${k}" title="${esc(t('還原預設值'))}" ${v === d || GO.running ? 'hidden' : ''}>↺</button></label>`;
  }).join('');
}
function renderGameOptions() {
  optRows($('#go-sound'), SOUND);
  optRows($('#go-video'), VIDEO);
  checks($('#go-video'), VIDEO_CHECKS);
  optRows($('#go-control'), CONTROL);
  checks($('#go-control'), CONTROL_CHECKS);
  $('#key-tabs').innerHTML = GO.presets.map(p => `<button type="button" role="tab" data-tab="${esc(p.name)}" aria-selected="${p.name === keyTab}">${esc(p.name)}${p.active ? `<em>${esc(t('使用中'))}</em>` : ''}</button>`).join('');
  const cur = GO.presets.find(p => p.name === keyTab);
  $('#key-hint').textContent = !cur ? t('找不到按鍵設定組。')
    : cur.active ? t('遊戲目前使用這一組，修改會直接套用。')
    : t('遊戲目前沒有使用這一組。修改後，在遊戲的「控制」→「按鍵設定」用 SaveMyKeybinds 載入「{name}」才會生效。', { name: cur.name });
  renderKeys();
}
function renderKeys() {
  const cur = GO.presets.find(p => p.name === keyTab), box = $('#key-list');
  if (!cur) return void (box.innerHTML = '');
  const bind = id => cur.binds[id] ?? GO.current[id];
  const used = {};
  for (const id of GO.keys) { const b = bind(id); if (b && b !== 'key.keyboard.unknown') used[b] = (used[b] || 0) + 1; }
  const q = $('#key-filter').value.trim().toLowerCase(), groups = {};
  for (const id of GO.keys) {
    const name = nm(id) || id, g = GO.names[id]?.group || t('其他');
    if (q && !`${name} ${g} ${keyLabel(bind(id))} ${id}`.toLowerCase().includes(q)) continue;
    (groups[g] ||= []).push({ id, name });
  }
  const order = Object.keys(groups).sort((a, b) => (b === 'Minecraft') - (a === 'Minecraft') || (a === t('其他')) - (b === t('其他')) || a.localeCompare(b));
  box.innerHTML = order.map(g => `<h4>${esc(g)}</h4>` + groups[g].map(({ id, name }) => {
    const b = bind(id), d = cur.defaults[id] ?? b, dup = used[b] > 1;
    return `<div class="key-row${dup ? ' dup' : ''}"><span title="${esc(id)}">${esc(name)}</span>`
      + `<button type="button" class="bind" data-bind="${esc(id)}" ${GO.running ? 'disabled' : ''} title="${dup ? esc(t('和其他按鍵重複')) : ''}">${esc(keyLabel(b))}</button>`
      + `<button type="button" class="reset" data-key-reset="${esc(id)}" title="${esc(t('還原預設值'))}" ${b === d || GO.running ? 'hidden' : ''}>↺</button></div>`;
  }).join('')).join('') || `<p class="hint">${t('沒有符合的按鍵。')}</p>`;
}
async function setOpt(c) {
  try { GO = { ...await api.call('game-option-set', c), names: GO.names }; }
  catch (e) { toast(errText(e), true); if (e.message === 'game_running') loadGameOptions(); return false; }
  return true;
}
$('#game-opts').addEventListener('input', e => {
  const k = e.target.dataset.opt, row = [...SOUND, ...VIDEO, ...CONTROL].find(r => r[0] === k);
  if (row) e.target.nextElementSibling.textContent = row[7](Number(e.target.value));
});
$('#game-opts').addEventListener('change', async e => {
  const k = e.target.dataset.opt;
  if (!k) return;
  const row = [...SOUND, ...VIDEO, ...CONTROL].find(r => r[0] === k);
  if (await setOpt({ option: k, value: row ? row[6](Number(e.target.value)) : String(e.target.checked) })) renderGameOptions();
});
$('#game-opts').addEventListener('click', async e => {
  const tab = e.target.closest('[data-tab]'), reset = e.target.closest('[data-reset]'), kr = e.target.closest('[data-key-reset]'), bind = e.target.closest('[data-bind]');
  if (tab) { keyTab = tab.dataset.tab; renderGameOptions(); }
  else if (reset && (await setOpt({ option: reset.dataset.reset, value: GO.defaults[reset.dataset.reset] }))) renderGameOptions();
  else if (kr) { const id = kr.dataset.keyReset, p = GO.presets.find(x => x.name === keyTab); if (await setOpt({ preset: keyTab, id, key: p.defaults[id] })) renderGameOptions(); }
  else if (bind && !capturing) startCapture(bind);
});
$('#key-filter').addEventListener('input', () => renderKeys());
// Rebinding like the game: press a key or a mouse button on the key's button; Esc clears the key; a left click anywhere else cancels.
function startCapture(btn) {
  capturing = btn;
  btn.classList.add('capturing');
  btn.textContent = t('按下按鍵…（Esc 清除）');
  const done = async key => {
    removeEventListener('keydown', onKey, true); removeEventListener('mousedown', onMouse, true); removeEventListener('blur', cancel);
    capturing = null;
    btn.classList.remove('capturing');
    if (key && (await setOpt({ preset: keyTab, id: btn.dataset.bind, key }))) renderGameOptions(); else renderKeys();
  };
  const onKey = e => {
    e.preventDefault(); e.stopPropagation();
    if (e.code === 'Escape') return done('key.keyboard.unknown');
    const k = codeKey(e.code);
    if (k) done(k);
  };
  const onMouse = e => {
    e.preventDefault(); e.stopPropagation();
    addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); }, { capture: true, once: true }); // or this click would start a new capture
    if (e.target.closest('[data-bind]') !== btn && e.button === 0) return done(null); // a left click elsewhere cancels
    done(['key.mouse.left', 'key.mouse.middle', 'key.mouse.right', 'key.mouse.4', 'key.mouse.5'][e.button] || null);
  };
  const cancel = () => done(null);
  setTimeout(() => { addEventListener('keydown', onKey, true); addEventListener('mousedown', onMouse, true); addEventListener('blur', cancel); }, 0);
}
$('#key-list').addEventListener('contextmenu', e => { if (capturing) e.preventDefault(); });

/* ---------- account & skin (the launcher's own Microsoft sign-in) ---------- */
let skinNew = null;
const pngImage = b64 => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b64; });
// A 3D player built from CSS boxes (no WebGL library); drag to turn it. Outer layer = each box again, slightly bigger.
// Old 64x32 skins reuse the right arm/leg and only have the hat layer.
const SKIN_S = 5; // screen px per skin pixel
function drawSkin(el, img, slim) {
  el.textContent = '';
  if (!img) return;
  const old = img.height === 32, a = slim ? 3 : 4, url = 'url("' + img.src + '")';
  const root = document.createElement('div');
  root.className = 'skin-model3d';
  // [base u, v, overlay u, v (-1 = none), w, h, d, centre x, y, outer-layer growth in skin px]
  const P = [
    [0, 0, 32, 0, 8, 8, 8, 8, 4, 0.5],
    [16, 16, 16, 32, 8, 12, 4, 8, 14, 0.25],
    [40, 16, 40, 32, a, 12, 4, 4 - a / 2, 14, 0.25],
    old ? [40, 16, -1, 0, a, 12, 4, 12 + a / 2, 14, 0] : [32, 48, 48, 48, a, 12, 4, 12 + a / 2, 14, 0.25],
    [0, 16, 0, 32, 4, 12, 4, 6, 26, 0.25],
    old ? [0, 16, -1, 0, 4, 12, 4, 10, 26, 0] : [16, 48, 0, 48, 4, 12, 4, 10, 26, 0.25],
  ];
  for (const [bu, bv, ou, ov, w, h, d, cx, cy, grow] of P) {
    root.append(box(bu, bv, w, h, d, cx, cy, 0));
    if (ou >= 0 && (!old || bv === 0)) root.append(box(ou, ov, w, h, d, cx, cy, grow));
  }
  el.append(root);
  turn(el);
  function box(u, v, w, h, d, cx, cy, grow) {
    const g = document.createElement('div'), S = SKIN_S;
    g.className = 'skin-box';
    g.style.transform = 'translate3d(' + (cx - 8) * S + 'px,' + (cy - 16) * S + 'px,0)'
      + (grow ? ' scale3d(' + (w + 2 * grow) / w + ',' + (h + 2 * grow) / h + ',' + (d + 2 * grow) / d + ')' : '');
    // [texture x, y, face w, h, transform]
    for (const [tx, ty, fw, fh, tf] of [
      [u + d, v + d, w, h, 'translateZ(' + d * S / 2 + 'px)'],
      [u + 2 * d + w, v + d, w, h, 'rotateY(180deg) translateZ(' + d * S / 2 + 'px)'],
      [u, v + d, d, h, 'rotateY(-90deg) translateZ(' + w * S / 2 + 'px)'],
      [u + d + w, v + d, d, h, 'rotateY(90deg) translateZ(' + w * S / 2 + 'px)'],
      [u + d, v, w, d, 'rotateX(90deg) translateZ(' + h * S / 2 + 'px)'],
      [u + d + w, v, w, d, 'rotateX(-90deg) translateZ(' + h * S / 2 + 'px)'],
    ]) {
      const f = document.createElement('div');
      Object.assign(f.style, {
        width: fw * S + 'px', height: fh * S + 'px', marginLeft: -fw * S / 2 + 'px', marginTop: -fh * S / 2 + 'px',
        backgroundImage: url, backgroundSize: 64 * S + 'px ' + (old ? 32 : 64) * S + 'px', backgroundPosition: -tx * S + 'px ' + -ty * S + 'px', backgroundRepeat: "no-repeat", transform: tf,
      });
      g.append(f);
    }
    return g;
  }
}
function turn(el) {
  if (el.yaw === undefined) { el.yaw = -30; el.pitch = -10; }
  if (el.firstChild) el.firstChild.style.transform = 'rotateX(' + el.pitch + 'deg) rotateY(' + el.yaw + 'deg)';
}
for (const el of $$('.skin3d')) {
  el.addEventListener('pointerdown', e => { el.drag = [e.clientX, e.clientY, el.yaw, el.pitch]; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    if (!el.drag) return;
    const [x, y, yaw, pitch] = el.drag;
    el.yaw = yaw + (e.clientX - x) * 0.8; el.pitch = Math.max(-60, Math.min(60, pitch - (e.clientY - y) * 0.5));
    turn(el);
  });
  el.addEventListener('pointerup', () => { el.drag = null; });
  el.addEventListener('pointercancel', () => { el.drag = null; });
}
async function loadSkin() {
  $('#acct-out').hidden = !!V?.account;
  $('#acct-in').hidden = !V?.account;
  if (!V?.account) return;
  try {
    const s = await api.call('skin');
    $$('input[name="skin-model"]').forEach(r => { r.checked = r.value === s.variant; });
    drawSkin($('#skin-now'), s.png && await pngImage(s.png), s.variant === 'slim');
  } catch (e) {
    if (e.message === 'login_required') { render(await api.call('refresh')); return openLogin(); }
    toast(errText(e), true);
  }
}
$('#skin-pick').addEventListener('click', () => $('#skin-file').click());
$('#skin-file').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const b64 = btoa(String.fromCharCode(...new Uint8Array(await f.arrayBuffer())));
  const img = await pngImage(b64).catch(() => null);
  if (!img || img.width !== 64 || (img.height !== 64 && img.height !== 32)) { skinNew = null; $('#skin-apply').disabled = true; return toast(t(ERR.skin_size), true); }
  skinNew = { b64, img };
  $('#skin-new-cap').textContent = f.name;
  drawSkin($('#skin-new'), img, $('input[name="skin-model"]:checked').value === 'slim');
  $('#skin-apply').disabled = false;
});
$$('input[name="skin-model"]').forEach(r => r.addEventListener('change', () => { if (skinNew) drawSkin($('#skin-new'), skinNew.img, r.value === 'slim'); }));
$('#skin-apply').addEventListener('click', async () => {
  if (!skinNew) return;
  const b = $('#skin-apply');
  b.disabled = true;
  try {
    const s = await api.call('skin-set', { png: skinNew.b64, variant: $('input[name="skin-model"]:checked').value });
    drawSkin($('#skin-now'), s.png && await pngImage(s.png), s.variant === 'slim');
    face = null; renderAccount();
    skinNew = null; drawSkin($('#skin-new'), null); $('#skin-new-cap').textContent = t('選擇檔案後在這裡預覽');
    toast(t('皮膚已更新'));
  } catch (e) { b.disabled = false; toast(errText(e), true); }
});

/* ---------- toast ---------- */
let toastTimer;
function toast(text, error = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', error);
  t.classList.add('show');
  sfx(error ? 'error' : 'ok');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ---------- boot ---------- */
(async () => {
  show(0);
  const idle = on => {
    document.body.classList.toggle('idle', on);
    embers.run(!on);
    if (on) { clearTimeout(timer); bgReel.pause(); $('#reel').pause(); for (const v of $$('#clips video')) v.pause(); }
    else {
      show(slide);
      if ($('.nav button[aria-current="page"]')?.dataset.view === 'gallery' && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        for (const v of $$('#clips video')) v.play().catch(() => {});
    }
  };
  addEventListener('blur', () => idle(true));
  addEventListener('focus', () => idle(false));
  if (!document.hasFocus()) idle(true);
  go('home');
  pingServer(); // main already holds the last feed, so this does not wait for the network
  try { render(await api.call('init')); } catch (e) { failed(e); }
})();
