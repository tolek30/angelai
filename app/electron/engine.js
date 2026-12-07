// Models: downloaded from angelhosting.xyz, checked against the sizes and hashes built into the app,
// and run by the bundled llama.cpp server on this PC only. One model is in memory at a time.
const { app, net } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nets = require('net');
const MANIFEST = require('./updates').manifest();
const BASE = 'https://angelhosting.xyz/ai-models/';

const dir = () => path.join(app.getPath('userData'), 'models');
const llama = () => app.isPackaged ? path.join(process.resourcesPath, 'llama', 'llama-server.exe') : path.join(__dirname, 'llama', 'llama-server.exe');
let server = null, running = null, port = 0, key = '', download = null, error = '';

const have = f => { try { return fs.statSync(path.join(dir(), f.name)).size === f.size; } catch { return false; } };
const installed = () => Object.keys(MANIFEST).filter(m => MANIFEST[m].files.every(have));
const partSize = f => { try { return fs.statSync(path.join(dir(), f.name + '.part')).size; } catch { return 0; } };
const total = m => MANIFEST[m].files.reduce((s, f) => s + f.size, 0);
const left = m => MANIFEST[m].files.reduce((s, f) => s + (have(f) ? 0 : Math.max(0, f.size - partSize(f))), 0);
const perModel = fn => Object.fromEntries(Object.keys(MANIFEST).map(m => [m, fn(m)]));
// the files of a model; some are shared (Cherub 0.5 and 0.6 are the same weights)
const filesOf = m => MANIFEST[m].files.map(f => f.name);
const others = m => installed().filter(x => x !== m);
const removable = m => { const keep = new Set(others(m).flatMap(filesOf)); return MANIFEST[m].files.filter(f => !keep.has(f.name)); };
const onDisk = name => { try { return fs.statSync(path.join(dir(), name)).size; } catch { return 0; } };
const frees = m => removable(m).reduce((s, f) => s + onDisk(f.name) + onDisk(f.name + '.part'), 0);
const shares = m => others(m).filter(x => filesOf(x).some(n => filesOf(m).includes(n)));
const status = () => ({ models: Object.keys(MANIFEST), installed: installed(), running, port, key, download, error,
  sizes: perModel(total), left: perModel(left), frees: perModel(frees), shares: perModel(shares) });

async function remove(model) {
  if (!Object.hasOwn(MANIFEST, model)) return { error: 'Unknown model.' };
  if (download?.state === 'running') return { error: 'Wait for the download to finish first.' };
  const files = removable(model);
  if (running && filesOf(running).some(n => files.some(f => f.name === n))) {
    const old = server;
    stop();
    if (old && old.exitCode === null) await new Promise(done => { old.once('exit', done); setTimeout(done, 5000); });
  }
  try { for (const f of files) for (const name of [f.name, f.name + '.part']) fs.rmSync(path.join(dir(), name), { force: true, maxRetries: 5, retryDelay: 300 }); }
  catch { return { error: 'A file is still in use. Close the GPU worker window and try again.' }; }
  if (download?.model === model) download = null;
  return {};
}

const STALL = 30000, TRIES = 6;
const sleep = ms => new Promise(done => setTimeout(done, ms));

// one connection: appends to the partial file until the server stops sending
async function receive(f, part, onSize) {
  let at = partSize(f);
  const abort = new AbortController();
  let timer;
  const watch = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(), STALL); };
  let file;
  try {
    watch();
    const r = await net.fetch(BASE + f.name, { headers: at ? { Range: `bytes=${at}-` } : {}, signal: abort.signal });
    if (!r.ok) throw new Error(`Server answered ${r.status}`);
    if (at && r.status !== 206) at = 0;
    file = await fs.promises.open(part, at ? 'a' : 'w');
    onSize(at);
    for await (const chunk of r.body) {
      watch();
      await file.write(chunk);
      onSize(at += chunk.length);
    }
  } finally {
    clearTimeout(timer);
    await file?.close();
  }
}

// A dropped or stalled connection continues where it stopped; it gives up only after several tries without progress.
async function fetchFile(f, onSize) {
  const part = path.join(dir(), f.name + '.part');
  if (partSize(f) > f.size) fs.rmSync(part);
  for (let failed = 0; partSize(f) < f.size;) {
    const before = partSize(f);
    try { await receive(f, part, onSize); }
    catch (e) { if (e.code === 'ENOSPC') throw new Error('Not enough free storage.'); }
    if (partSize(f) >= f.size) break;
    failed = partSize(f) > before ? 1 : failed + 1;
    if (failed >= TRIES) throw new Error('The connection keeps dropping. Press Download to continue where it stopped.');
    await sleep(2000 * failed);
  }
  onSize(f.size);
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
  if (hash.digest('hex') !== f.sha256) { fs.rmSync(part); throw new Error('The download was damaged. Try again.'); }
  fs.renameSync(part, path.join(dir(), f.name));
}

function get(model) {
  if (!Object.hasOwn(MANIFEST, model) || download?.state === 'running') return false;
  const files = MANIFEST[model].files, all = total(model);
  const progress = () => Math.min(99, Math.floor(100 * (all - left(model)) / all));
  download = { model, pct: progress(), state: 'running' };
  (async () => {
    fs.mkdirSync(dir(), { recursive: true });
    for (const f of files) if (!have(f)) {
      const others = all - left(model) - partSize(f);
      await fetchFile(f, size => { download.pct = Math.min(99, Math.floor(100 * (others + size) / all)); });
    }
    download = { model, pct: 100, state: 'done' };
  })().catch(e => { download = { model, pct: 0, state: 'failed', message: e.message }; });
  return true;
}

const freePort = () => new Promise(done => { const s = nets.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });

function stop() {
  if (server) { server.removeAllListeners('exit'); server.removeAllListeners('error'); server.on('error', () => {}); server.kill(); }
  server = null; running = null;
}

async function start(model) {
  if (!installed().includes(model)) return false;
  if (running === model && server) return true;
  stop();
  port = await freePort(); key = crypto.randomBytes(24).toString('hex'); error = '';
  const files = MANIFEST[model].files.map(f => path.join(dir(), f.name));
  const args = ['-m', files[0], '--host', '127.0.0.1', '--port', String(port), ...(MANIFEST[model].args || (model.startsWith('cherub') ? ['-c', '16384'] : ['-c', '8192', '-ngl', '99'])), '--jinja', '--no-webui'];
  if (files[1]) args.push('--mmproj', files[1], '--image-max-tokens', '1024');
  // a small helper guesses the next words and the model only has to check them: same answers, sooner. It needs the single-conversation setting: with several slots it is over ten times slower
  if (MANIFEST[model].draft) args.push('--parallel', '1', '--spec-type', 'draft-mtp', '-md', path.join(dir(), MANIFEST[model].draft), '--spec-draft-n-max', '3');
  server = spawn(llama(), args, { windowsHide: true, stdio: 'ignore', env: { ...process.env, LLAMA_API_KEY: key } });
  running = model;
  const failed = () => { server = null; running = null; error = 'The model engine stopped. Close other GPU apps and try again.'; };
  server.on('error', failed);
  server.on('exit', failed);
  return true;
}

module.exports = { status, get, start, stop, remove };
