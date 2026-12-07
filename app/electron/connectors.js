// Connectors (remote MCP servers) and the skills library, on the Windows side.
// Keys and sign-in tokens stay in this process, encrypted; the page only ever sees names and results.
const { app, safeStorage, shell, net, dialog } = require('electron');
const local = require('./local');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const LIBRARY = process.env.AH_SKILLS || 'https://angelhosting.xyz/ai-cloud/skills';
const PORT = 47823;                       // where a sign-in comes back to, on this computer only
const MAX = 2 * 1024 * 1024;
// Chromium's network stack: it follows the system proxy and uses HTTP/2, which some of these servers need
const web = (url, init) => net?.fetch ? net.fetch(url, { ...init, credentials: 'omit' }) : fetch(url, init);
const file = () => path.join(app.getPath('userData'), 'connectors.json');
const skillsHome = () => path.join(app.getPath('userData'), 'skills');

const load = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return []; } };
const save = list => fs.writeFileSync(file(), JSON.stringify(list));
const seal = value => {
  if (!value) return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows cannot keep this safely on this account.');
  return safeStorage.encryptString(JSON.stringify(value)).toString('base64');
};
const unseal = text => { try { return text ? JSON.parse(safeStorage.decryptString(Buffer.from(text, 'base64'))) : null; } catch { return null; } };

// only https, except a server on this computer
function address(url) {
  const u = new URL(String(url));
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) throw new Error('A connector address has to start with https://');
  if (u.username || u.password) throw new Error('Put the key in its own box, not in the address.');
  return u.href;
}

const view = c => ({ id: c.id, name: c.name, url: c.url, on: c.on !== false, auth: c.auth, signedIn: c.auth === 'none' || c.auth === 'local' || !!c.secret,
  local: c.auth === 'local', preset: c.preset || '', where: c.auth === 'local' ? 'On this PC' : new URL(c.url).hostname });

// a program is only added after the user has seen exactly what will run, in a dialog the page cannot press
async function confirmRun(name, command, downloads) {
  const shown = command.map(p => /\s/.test(p) ? '"' + p + '"' : p).join(' ');
  const answer = await dialog.showMessageBox({ type: 'warning', buttons: ['Cancel', 'Add'], defaultId: 0, cancelId: 0, noLink: true,
    title: 'Add a local connector', message: `Let "${name}" run a program on this computer?`,
    detail: shown + (downloads ? '\n\nThe first start downloads this program from the internet.' : '') + '\n\nA program has the same access to your files as you do. Only add ones you trust.' });
  return answer.response === 1;
}

async function addLocal({ preset, name, line }) {
  const list = load(), known = Object.hasOwn(local.PRESETS, preset) ? local.PRESETS[preset] : null;
  if (list.length >= 20) throw new Error('Remove a connector first: there is room for 20.');
  if (known && list.some(c => c.preset === preset)) throw new Error('That connector is already added.');
  if (known?.needs && !local.onPath(known.needs)) throw new Error(local.NEEDS[known.needs]);
  const why = known?.missing?.();
  if (why) throw new Error(why);
  let folder = '';
  if (known?.folder) {
    const pick = await dialog.showOpenDialog({ title: 'Which folder may it work in?', properties: ['openDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return { cancelled: true };
    folder = pick.filePaths[0];
    if (local.unsafe(folder)) throw new Error('That folder name has characters the program cannot take. Pick another folder.');
  }
  const command = known ? known.command(folder) : local.split(line);
  const label = String(known ? known.name : name || 'My server').slice(0, 40);
  if (!await confirmRun(label, command, known ? !!known.needs : /\b(npx|uvx)\b/.test(command.join(' ')))) return { cancelled: true };
  const c = { id: 'c' + crypto.randomBytes(4).toString('hex'), name: label, url: '', on: true, auth: 'local', preset: known ? preset : '', command };
  const now = load();
  now.push(c);
  save(now);
  return view(c);
}
const find = (list, id) => { const c = list.find(x => x.id === id); if (!c) throw new Error('That connector is gone.'); return c; };

async function limited(r) {
  const parts = [];
  let size = 0;
  for await (const chunk of r.body || []) {
    size += chunk.length;
    if (size > MAX) throw new Error('The connector sent too much at once.');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}

// one MCP message. Redirects are refused, so a key never travels to another address
async function send(c, token, body, session, version) {
  const r = await web(c.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000), body,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { 'Mcp-Session-Id': session } : {}), ...(version ? { 'MCP-Protocol-Version': version } : {}) } });
  let text = '';
  const type = r.headers.get('content-type') || '';
  // a notification has no answer to wait for
  if (JSON.parse(body || '{}').id === undefined) r.body?.cancel().catch(() => {});
  else if (type.includes('event-stream')) {
    // a stream may stay open, so stop at the answer
    const want = JSON.parse(body).id, decoder = new TextDecoder(), reader = r.body.getReader();
    for (;;) {
      // some servers cut the stream off instead of ending it; what arrived still counts
      const { done, value } = await reader.read().catch(e => { if (text) return { done: true }; throw e; });
      if (value) text += decoder.decode(value, { stream: true });
      if (text.length > MAX) throw new Error('The connector sent too much at once.');
      const found = want !== undefined && text.split(/\r?\n/).some(l => { if (!l.startsWith('data:')) return false; try { return JSON.parse(l.slice(5)).id === want; } catch { return false; } });
      if (done || found) { reader.cancel().catch(() => {}); break; }
    }
  } else text = await limited(r);
  return { status: r.status, type, session: r.headers.get('mcp-session-id') || '', text, www: r.headers.get('www-authenticate') || '' };
}

// ---- signing in (OAuth with PKCE) ----
async function getJson(url) {
  try {
    const r = await web(address(url), { signal: AbortSignal.timeout(10000) });
    return r.ok ? JSON.parse(await limited(r)) : null;
  } catch { return null; }
}

async function discover(c) {
  const probe = await send(c, '', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'AngelHosting AI', version: '1' } } }));
  const u = new URL(c.url), tail = u.pathname.replace(/\/$/, '');
  const hint = /resource_metadata="([^"]+)"/.exec(probe.www)?.[1];
  const resource = (hint && await getJson(hint)) || await getJson(u.origin + '/.well-known/oauth-protected-resource' + tail) || await getJson(u.origin + '/.well-known/oauth-protected-resource');
  const server = new URL(resource?.authorization_servers?.[0] || u.origin), sub = server.pathname.replace(/\/$/, '');
  const meta = await getJson(server.origin + '/.well-known/oauth-authorization-server' + sub) || await getJson(server.origin + '/.well-known/openid-configuration' + sub)
    || await getJson(server.href.replace(/\/$/, '') + '/.well-known/openid-configuration');
  if (!meta?.authorization_endpoint || !meta.token_endpoint) throw new Error('This service does not offer a sign-in the app can use. Add it with a key instead, if it gives you one.');
  const scope = c.scope || /\bscope="([^"]+)"/.exec(probe.www)?.[1] || (resource?.scopes_supported || []).join(' ');
  return { meta, scope, resource: resource?.resource || c.url };
}

async function tokenCall(endpoint, form) {
  const r = await web(address(endpoint), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString() });
  let data = {};
  try { data = JSON.parse(await limited(r)); } catch {}
  if (!r.ok || !data.access_token) throw new Error('The sign-in was refused: ' + String(data.error_description || data.error || r.status).slice(0, 200));
  return data;
}

let waiting = null;
function comeBack(state) {
  waiting?.close();
  return new Promise((done, fail) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback' || u.searchParams.get('state') !== state) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end('<!doctype html><meta charset=utf-8><body style="font:16px system-ui;padding:40px">You can close this page and go back to the app.');
      finish(u.searchParams.get('code') ? null : new Error('The sign-in was cancelled.'), u.searchParams.get('code'));
    });
    const timer = setTimeout(() => finish(new Error('The sign-in took too long.')), 300000);
    function finish(error, code) { clearTimeout(timer); server.close(); if (waiting === server) waiting = null; error ? fail(error) : done(code); }
    server.on('error', () => finish(new Error('Another sign-in is still open. Close it and try again.')));
    server.on('close', () => { clearTimeout(timer); fail(new Error('The sign-in was replaced by a newer one.')); });
    server.listen(PORT, '127.0.0.1');
    waiting = server;
  });
}

async function signin(id, open = url => shell.openExternal(url)) {
  const list = load(), c = find(list, id), redirect = `http://127.0.0.1:${PORT}/callback`;
  const { meta, scope, resource } = await discover(c);
  const google = new URL(meta.authorization_endpoint).hostname === 'accounts.google.com';
  const own = unseal(c.client);
  let client = own;
  if (!client) {
    if (!meta.registration_endpoint) throw new Error('This service needs your own app ID. Remove it and add it again with the client ID from its developer page.');
    const r = await web(address(meta.registration_endpoint), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'AngelHosting AI', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
    let data = {};
    try { data = JSON.parse(await limited(r)); } catch {}
    if (!r.ok || !data.client_id) throw new Error('This service does not let new apps sign in yet.');
    client = { id: data.client_id, secret: data.client_secret || '' };
  }
  const verifier = crypto.randomBytes(48).toString('base64url'), state = crypto.randomBytes(16).toString('base64url');
  const url = new URL(address(meta.authorization_endpoint));
  const ask = { response_type: 'code', client_id: client.id, redirect_uri: redirect, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...(scope ? { scope } : {}), ...(google ? { access_type: 'offline', prompt: 'consent' } : { resource }) };
  for (const [k, v] of Object.entries(ask)) url.searchParams.set(k, v);
  const back = comeBack(state);
  await open(url.href);
  const code = await back;
  const tokens = await tokenCall(meta.token_endpoint, { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: client.id, code_verifier: verifier,
    ...(client.secret ? { client_secret: client.secret } : {}), ...(google ? {} : { resource }) });
  const now = load(), fresh = find(now, id);
  fresh.secret = seal({ access: tokens.access_token, refresh: tokens.refresh_token || '', until: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0, endpoint: meta.token_endpoint, client });
  save(now);
  return view(fresh);
}

async function token(id, force) {
  const list = load(), c = find(list, id), s = unseal(c.secret);
  if (c.auth === 'none') return '';
  if (!s) throw new Error(`Sign in to ${c.name} first, in Settings, Connectors.`);
  if (c.auth === 'token') return s.access;
  if (!(force || (s.until && s.until < Date.now() + 60000)) || !s.refresh) return s.access;
  const t = await tokenCall(s.endpoint, { grant_type: 'refresh_token', refresh_token: s.refresh, client_id: s.client.id, ...(s.client.secret ? { client_secret: s.client.secret } : {}) });
  c.secret = seal({ ...s, access: t.access_token, refresh: t.refresh_token || s.refresh, until: t.expires_in ? Date.now() + t.expires_in * 1000 : 0 });
  save(list);
  return t.access_token;
}

// ---- the skills library ----
const skillName = name => { if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(String(name))) throw new Error('There is no skill with that name.'); return String(name); };
const installed = name => fs.existsSync(path.join(skillsHome(), name, 'SKILL.md'));
async function fromLibrary(where) {
  const r = await web(LIBRARY + where, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('The skills library could not be reached.');
  return limited(r);
}

const CALLS = {
  list: () => load().map(view),
  add({ name, url, token: key, auth, clientId, clientSecret, scope }) {
    const list = load(), href = address(url);
    if (list.some(c => c.url === href)) throw new Error('That connector is already added.');
    if (list.length >= 20) throw new Error('Remove a connector first: there is room for 20.');
    const c = { id: 'c' + crypto.randomBytes(4).toString('hex'), name: String(name || new URL(href).hostname).slice(0, 40), url: href, on: true,
      auth: key ? 'token' : ['oauth', 'none'].includes(auth) ? auth : 'none', scope: String(scope || '').slice(0, 1000) };
    if (key) c.secret = seal({ access: String(key).trim() });
    if (clientId) c.client = seal({ id: String(clientId).trim(), secret: String(clientSecret || '').trim() });
    list.push(c);
    save(list);
    return view(c);
  },
  addLocal,
  // is the other program there? Blender's server starts happily with no Blender behind it
  async check({ id }) {
    const c = find(load(), id);
    return { problem: (c.auth === 'local' && await local.PRESETS[c.preset]?.ready?.()) || '' };
  },
  remove({ id }) { local.stop(id); save(load().filter(c => c.id !== id)); return true; },
  toggle({ id, on }) { const list = load(); find(list, id).on = !!on; save(list); if (!on) local.stop(id); return true; },
  signin: ({ id }) => signin(id),
  async post({ id, body, session, version }) {
    const c = find(load(), id);
    if (c.auth === 'local') return local.send(id, c.command, String(body), session);
    let r = await send(c, await token(id), String(body), session, version);
    if (r.status === 401 && c.auth === 'oauth') r = await send(c, await token(id, true), String(body), session, version);
    return { status: r.status, type: r.type, session: r.session, text: r.text };
  },
  async library() {
    const list = JSON.parse(await fromLibrary(''));
    return list.map(s => ({ name: skillName(s.name), description: String(s.description || '').slice(0, 200), installed: installed(s.name) }));
  },
  async install({ name }) {
    const n = skillName(name), text = await fromLibrary('/' + n);
    fs.mkdirSync(path.join(skillsHome(), n), { recursive: true });
    fs.writeFileSync(path.join(skillsHome(), n, 'SKILL.md'), text);
    return true;
  },
  uninstall({ name }) {
    const dir = path.join(skillsHome(), skillName(name));
    // only the file the library put there; anything else the user added to the folder stays
    fs.rmSync(path.join(dir, 'SKILL.md'), { force: true });
    try { fs.rmdirSync(dir); } catch {}
    return true;
  },
};

async function call(name, args) {
  try {
    if (!Object.hasOwn(CALLS, name)) throw new Error('Unknown action.');
    return await CALLS[name](args || {});
  } catch (e) { return { error: e.message === 'fetch failed' || e.message.startsWith('net::') ? 'It could not be reached.' : e.message }; }
}

module.exports = { call, signin, PORT, stopAll: local.stopAll };
