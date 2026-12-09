// App window and the bridge between the page, the model engine and the AngelHosting account.
const { app, BrowserWindow, ipcMain, net, shell } = require('electron');
const path = require('path');
const account = require('./account');
const engine = require('./engine');
const code = require('./code');
const connectors = require('./connectors');
const webfetch = require('./webfetch');
const updates = require('./updates');

let win = null;

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  win = new BrowserWindow({ width: 1400, height: 900, minWidth: 760, minHeight: 520, backgroundColor: '#080808',
    autoHideMenuBar: true, icon: path.join(__dirname, 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false } });
  win.removeMenu();
  // source links open in the user's own browser
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => app.quit());   // the hidden account window must not keep the app alive
  show();
});

// the installed pages, or a newer signed update; a broken update falls back by itself
let waiting = null;
function show() {
  const { dir, updated } = updates.current();
  clearTimeout(waiting);
  if (updated) waiting = setTimeout(() => { updates.discard(); show(); }, 20000);
  win.loadFile(path.join(dir, 'index.html'));
}
app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });

const handle = (name, fn) => ipcMain.handle(name, (e, ...args) => win && e.sender === win.webContents ? fn(...args) : null);
handle('update-ready', () => clearTimeout(waiting));
handle('update-install', async (url, signature) => {
  const done = await updates.install(url, signature);
  // starting again picks up the new files everywhere, the model engine included
  if (!done.error) setTimeout(() => { engine.stop(); app.relaunch(); app.exit(0); }, 800);
  return done;
});
handle('models-status', () => engine.status());
handle('models-download', model => engine.get(model));
handle('models-start', model => engine.start(model));
handle('models-stop', () => engine.stop());
handle('models-remove', model => engine.remove(model));
// the question's words go to DuckDuckGo and nowhere else; the page is only read as text
handle('web-search', async query => {
  const r = await net.fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(String(query).slice(0, 200)), {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' },
    signal: AbortSignal.timeout(9000) });
  return r.status === 200 ? (await r.text()).slice(0, 400000) : '';
});
// one page, as text: the page asks the user first unless the address came from the user or from a search
handle('web-fetch', url => webfetch.read(url, webfetch.viaElectron(net)));
handle('code', (name, args) => code.call(win, name, args));
handle('connectors', (name, args) => connectors.call(name, args));
handle('ah-connect', () => account.connect(win));
handle('ah-disconnect', () => account.disconnect());
handle('ah-api', (name, args) => account.call(name, args));

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { engine.stop(); connectors.stopAll(); });
