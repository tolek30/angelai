// In-app updates: the pages and the shared logic can be replaced without running the installer again.
// A bundle is one file signed with AngelHosting's private key. Nothing is used unless the signature matches.
const { app, net } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PUBLIC = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqwVmkgv9GUt1soioVhjKxugJO3Ai44P+pDhEsoDiac6g2hL0V33EaDgnzHjk/bBLJTZqxA+UygR1VWfjEFb2uw==';
const PLATFORM = 'windows';
// only these names are ever written, whatever a bundle says
const NAMES = ['index.html', 'ui.js', 'agent.js', 'brain.js', 'modes.js', 'work.js', 'knowledge.js', 'manifest.json'];
const FROM = /^https:\/\/angelhosting\.xyz\/ai-models\/[A-Za-z0-9._-]+$/;
const LIMIT = 8 * 1024 * 1024;

const folder = () => path.join(app.getPath('userData'), 'updates');
const saved = () => path.join(folder(), 'bundle.json');
const newer = (a, b) => { const x = String(a).split('.'), y = String(b).split('.'); for (let i = 0; i < 3; i++) { const d = (Number(x[i]) || 0) - (Number(y[i]) || 0); if (d) return d > 0; } return false; };

// the bundle's contents when it is genuine and fits this installation, otherwise a reason
function open(bytes, signature) {
  const key = crypto.createPublicKey({ key: Buffer.from(PUBLIC, 'base64'), format: 'der', type: 'spki' });
  if (!crypto.verify('sha256', bytes, key, Buffer.from(String(signature), 'base64'))) throw new Error('The update is not signed by AngelHosting.');
  const bundle = JSON.parse(bytes.toString('utf8'));
  if (bundle.platform !== PLATFORM || !/^\d+\.\d+\.\d+$/.test(bundle.version) || !NAMES.every(n => typeof bundle.files?.[n] === 'string')) throw new Error('The update is not complete.');
  if (newer(bundle.minShell, app.getVersion())) throw new Error('This update needs the new installer.');
  return bundle;
}

let chosen;
// the folder holding the newest app files: the installed ones, or a verified update
function current() {
  if (chosen) return chosen;
  chosen = { dir: __dirname, version: app.getVersion(), updated: false };
  try {
    const bundle = open(fs.readFileSync(saved()), fs.readFileSync(saved() + '.sig', 'utf8'));
    if (!newer(bundle.version, app.getVersion())) return chosen;
    // written out again from the signed file on every start, so edited copies do not survive
    const live = path.join(folder(), 'live');
    fs.rmSync(live, { recursive: true, force: true });
    fs.mkdirSync(live, { recursive: true });
    for (const name of NAMES) fs.writeFileSync(path.join(live, name), bundle.files[name]);
    chosen = { dir: live, version: bundle.version, updated: true };
  } catch {}
  return chosen;
}

const manifest = () => JSON.parse(fs.readFileSync(path.join(current().dir, 'manifest.json'), 'utf8'));

async function install(url, signature) {
  try {
    if (!FROM.test(String(url))) throw new Error('That is not an AngelHosting download.');
    const r = await net.fetch(url, { signal: AbortSignal.timeout(60000), cache: 'no-store' });
    if (!r.ok) throw new Error('The update could not be downloaded.');
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length > LIMIT) throw new Error('The update is too large.');
    const bundle = open(bytes, signature);
    if (!newer(bundle.version, current().version)) throw new Error('This version is already installed.');
    fs.mkdirSync(folder(), { recursive: true });
    fs.writeFileSync(saved(), bytes);
    fs.writeFileSync(saved() + '.sig', String(signature));
    return { version: bundle.version };
  } catch (e) { return { error: e.message }; }
}

// an update whose window never reports ready is thrown away
function discard() {
  fs.rmSync(saved(), { force: true });
  fs.rmSync(saved() + '.sig', { force: true });
  chosen = { dir: __dirname, version: app.getVersion(), updated: false };
}

module.exports = { current, manifest, install, discard };
