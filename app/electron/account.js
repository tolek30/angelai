// AngelHosting account access. The user signs in on the real site; this app never sees the password.
// Only the calls listed in CALLS can be made, with the signed-in session.
const { BrowserWindow, session } = require('electron');
const ORIGIN = 'https://manage.angelhosting.xyz';
const PARTITION = 'persist:angelhosting';

const id = v => { if (!/^[\w-]{1,64}$/.test(String(v))) throw new Error('Invalid id'); return String(v); };
// a path inside a server: no parent folders, no odd characters
const path = v => { const p = String(v || '/'); if (p.length > 300 || /(^|\/)\.\.(\/|$)|[\0\r\n]/.test(p)) throw new Error('Invalid path'); return p; };
const runtime = (a, rest) => `/api/servers/${id(a.server)}/runtime/${rest}`;
const CALLS = {
  files: a => ['GET', runtime(a, 'files?directory=' + encodeURIComponent(path(a.folder)))],
  file: a => ['GET', runtime(a, 'files/contents?file=' + encodeURIComponent(path(a.path)))],
  write: a => ['POST', runtime(a, 'files/write'), { file: path(a.path), content: String(a.content) }],
  command: a => ['POST', runtime(a, 'command'), { command: String(a.command).slice(0, 2000) }],
  activity: a => ['GET', runtime(a, 'activity')],
  startup: a => ['GET', runtime(a, 'startup')],
  backups: a => ['GET', runtime(a, 'backups')],
  backup: a => ['POST', runtime(a, 'backups'), {}],
  tickets: () => ['GET', '/api/tickets'],
  account: () => ['GET', '/api/servers/create-data'],
  servers: () => ['GET', '/api/servers'],
  resources: a => ['GET', `/api/servers/${id(a.server)}/runtime/resources`],
  products: a => ['GET', `/api/products/by-location/${id(a.egg)}/${id(a.location)}`],
  power: a => {
    if (!['start', 'stop', 'restart'].includes(a.signal)) throw new Error('Invalid signal');
    return ['POST', `/api/servers/${id(a.server)}/runtime/power`, { signal: a.signal }];
  },
  create: a => ['POST', '/api/servers/create', { name: String(a.name).slice(0, 191), egg: id(a.egg), location: id(a.location), product: id(a.product) }],
};

let worker = null;
const prefs = { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false };

async function page() {
  if (worker && !worker.isDestroyed()) return worker;
  const w = new BrowserWindow({ show: false, webPreferences: prefs });
  await w.loadURL(ORIGIN + '/login');
  worker = w;
  return w;
}

async function call(name, args = {}) {
  if (!Object.hasOwn(CALLS, name)) return { status: 0, error: 'Unknown action' };
  try {
    const [method, path, body] = CALLS[name](args);
    const w = await page();
    if (new URL(w.webContents.getURL()).origin !== ORIGIN) await w.loadURL(ORIGIN + '/login');
    return await w.webContents.executeJavaScript(`(async () => {
      const token = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '');
      const r = await fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'X-XSRF-TOKEN': token },
        body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} });
      let data = null; try { data = await r.json(); } catch {}
      return { status: r.status, data };
    })()`);
  } catch (e) { return { status: 0, error: String(e.message || e) }; }
}

// shows the real login page and resolves true once the session works
function connect(parent) {
  return new Promise(resolve => {
    const w = new BrowserWindow({ parent, modal: true, width: 520, height: 760, title: 'Sign in: manage.angelhosting.xyz', webPreferences: prefs });
    w.removeMenu();
    w.on('page-title-updated', e => e.preventDefault());
    let done = false;
    const timer = setInterval(async () => {
      if (w.isDestroyed() || !w.webContents.getURL().startsWith(ORIGIN) || /\/(login|register|password)/.test(w.webContents.getURL())) return;
      if (worker && !worker.isDestroyed()) { worker.destroy(); worker = null; }
      if ((await call('account')).status === 200 && !done) { done = true; w.close(); }
    }, 1500);
    w.on('closed', () => { clearInterval(timer); resolve(done); });
    w.loadURL(ORIGIN + '/login');
  });
}

async function disconnect() {
  if (worker && !worker.isDestroyed()) worker.destroy();
  worker = null;
  await session.fromPartition(PARTITION).clearStorageData();
}

module.exports = { call, connect, disconnect };
