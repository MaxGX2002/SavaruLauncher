const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['init', 'refresh', 'install', 'play', 'login', 'login-cancel', 'logout', 'settings', 'ping', 'open', 'link', 'copy', 'win', 'comments', 'comment', 'game-options', 'game-option-set', 'skin', 'skin-set', 'mods', 'mod-toggle', 'logs', 'log-read', 'log-upload', 'pick-java', 'data-move', 'instance-add', 'instance-del'];
// auto-update / self-update were sent but never let through before 0.7.0, so the page only caught up on Play.
const EVENTS = ['progress', 'game', 'login-code', 'auto-update', 'self-update', 'feed'];

contextBridge.exposeInMainWorld('savaru', {
  call: async (ch, arg) => {
    if (!CALLS.includes(ch)) throw new Error('unknown call ' + ch);
    const r = await ipcRenderer.invoke(ch, arg);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  on: (ch, fn) => { if (EVENTS.includes(ch)) ipcRenderer.on(ch, (e, d) => fn(d)); },
});
