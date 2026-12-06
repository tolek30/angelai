// Cloud mode on SaladCloud: wakes a GPU container group when someone chats, stops it when they leave.
//   node salad.js               run the connector (same address and answers as host.js)
//   node salad.js models        check that every model file is on the web server, upload what is missing, then exit
//   node salad.js status        show the container group's state and today's running time
//   node salad.js start [id]    start the group by hand (default model if none given)
//   node salad.js stop          stop the group now
//   node salad.js group         print the container group definition to create on Salad
// Settings (no secrets) live in cloud-data/salad.json. The Salad API key is read from the SALAD_API_KEY
// environment variable or cloud-data/salad.key, and is never printed or sent anywhere but Salad.
// Messages and replies are never written to disk or to the console.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { readJson, hash, owner, over, clean } = require('./common');

const HOME = process.env.AH_CLOUD_HOME || path.resolve(__dirname, '..', '..', 'cloud-data');
const CODES = path.join(HOME, 'codes.json');
const USAGE = path.join(HOME, 'salad-usage.json');
const CFG = {
  org: '', project: '', group: 'mainangeliahosting',
  api: 'https://api.salad.com/api/public',
  gateway: '',                       // https://<name>.salad.cloud, found from Salad when empty
  port: 8787, host: '127.0.0.1',
  modelBase: 'https://angelhosting.xyz/ai-models',   // where the container downloads model files from
  models: null,                      // ids to offer; null = every model in the manifest that is fully uploaded
  defaultModel: 'cherub-0.6',
  idleMinutes: 20,                   // stop this long after the last chat
  maxRunHours: 12,                   // never stay on longer than this in one go
  maxHoursPerDay: 10,                // refuse to wake it once this much running time was used today
  wakeMinutes: 45,                   // give up waiting for the container after this long
  pollSeconds: 15,
  keepAwake: [],                     // [{ "from": "15:00", "to": "22:00" }] local time: started ahead, never stopped inside
  sshTarget: '', remoteDir: '/var/www/angelhosting-ai', sourceDir: '', scp: 'scp', ssh: 'ssh',
  startupMinutes: 30,                // how long Salad waits for the engine's port before killing the container: the model files are fetched first
  draft: true,                       // false: leave out the speed-up helper (for an engine that cannot use it)
  ...readJson(path.join(HOME, 'salad.json'), {}),
};
const MANIFEST = readJson(process.env.AH_MANIFEST || [path.join(__dirname, 'manifest.json'), path.join(__dirname, '..', 'app', 'electron', 'manifest.json')].find(fs.existsSync), {});
const MAX_BODY = 12 * 1024 * 1024, MAX_QUEUE = 4, PER_MINUTE = 90, TIME_LIMIT = 10 * 60 * 1000;
const say = text => console.log(`${new Date().toLocaleTimeString()}  ${text}`);
const sleep = ms => new Promise(f => setTimeout(f, ms));
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

function apiKey() {
  const key = process.env.SALAD_API_KEY || (fs.existsSync(path.join(HOME, 'salad.key')) ? fs.readFileSync(path.join(HOME, 'salad.key'), 'utf8').trim() : '');
  if (!key) throw new Error('No Salad API key. Set SALAD_API_KEY or put it in cloud-data/salad.key.');
  return key;
}

// ---- Salad's API ----
async function salad(method, tail, body) {
  const url = `${CFG.api}/organizations/${CFG.org}/projects/${CFG.project}/containers/${CFG.group}${tail}`;
  const r = await fetch(url, { method, signal: AbortSignal.timeout(30000), body: body ? JSON.stringify(body) : undefined,
    headers: { 'Salad-Api-Key': apiKey(), ...(body ? { 'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json' } : {}) } });
  const text = await r.text();
  if (!r.ok) throw new Error(`Salad ${method} ${tail || '/'} answered ${r.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return {}; }
}
async function state() {
  const g = await salad('GET', '');
  const counts = g.current_state?.instance_status_counts || {};
  return { status: g.current_state?.status || 'unknown', running: counts.running_count || 0, dns: g.networking?.dns || '', script: (g.container?.command || [])[2] || '', startupSeconds: (g.startup_probe?.initial_delay_seconds || 0) + (g.startup_probe?.failure_threshold || 0) * (g.startup_probe?.period_seconds || 0) };
}
const asleep = s => ['stopped', 'succeeded', 'failed'].includes(s.status);
const gatewayBase = s => (CFG.gateway || (s.dns ? `https://${s.dns}` : '')).replace(/\/+$/, '');
async function gatewayHealthy(base) {
  try { return base && (await fetch(base + '/health', { headers: { 'Salad-Api-Key': apiKey() }, signal: AbortSignal.timeout(8000) })).ok; } catch { return false; }
}

// Salad allows at most 20 failures, 120 s apart. 20 x 90 s = 30 min. One success is enough: the connector asks the gateway, not this probe.
const startupProbe = () => ({ tcp: { port: 8080 }, initial_delay_seconds: 0, period_seconds: 90, timeout_seconds: 10, success_threshold: 1, failure_threshold: Math.min(20, Math.ceil(CFG.startupMinutes * 60 / 90)) });

// ---- what the container runs: it fetches its own model files, checks them, then starts the engine ----
const filesOf = id => MANIFEST[id]?.files || [];
function script(id) {
  const m = MANIFEST[id], files = filesOf(id);
  if (!m || !files.length) throw new Error(`Unknown model ${id}.`);
  for (const f of files) if (!SAFE_NAME.test(f.name) || !/^[0-9a-f]{64}$/.test(f.sha256 || '') || !Number.isInteger(f.size)) throw new Error(`Bad manifest entry for ${f.name}.`);
  const [model, projector] = files, draft = CFG.draft && m.draft && files.find(f => f.name === m.draft);
  const fetch1 = ['set -u', 'D=/tmp/models; mkdir -p "$D"',
    `B='${CFG.modelBase.replace(/'/g, '')}'`,
    'get() { n="$1"; s="$2"; h="$3"',
    '  if [ "$(stat -c %s "$D/$n" 2>/dev/null || echo 0)" != "$s" ]; then',
    '    rm -f "$D/$n.part"; echo "downloading $n"',
    '    if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 5 --retry-delay 5 -o "$D/$n.part" "$B/$n" || return 1',
    '    else wget -q -O "$D/$n.part" "$B/$n" || return 1; fi',
    '    mv "$D/$n.part" "$D/$n"',
    '  fi',
    '  if command -v sha256sum >/dev/null 2>&1; then echo "$h  $D/$n" | sha256sum -c - >/dev/null 2>&1 || { echo "wrong checksum: $n"; rm -f "$D/$n"; return 1; }; fi',
    '}'];
  const wanted = [model, ...(projector && projector !== draft ? [projector] : []), ...(draft ? [draft] : [])];
  const args = ['-m', `"$D/${model.name}"`, '--host', "'::'", '--port', '8080', ...(m.args || (id.startsWith('cherub') ? ['-c', '16384', '-ngl', '99'] : ['-c', '8192', '-ngl', '99'])),
    '--parallel', '1', '--jinja', '--no-webui', '--alias', id,
    ...(projector && projector !== draft ? ['--mmproj', `"$D/${projector.name}"`, '--image-max-tokens', '1024'] : []),
    ...(draft ? ['--spec-type', 'draft-mtp', '-md', `"$D/${draft.name}"`, '--spec-draft-n-max', '3'] : [])];
  return [`# model: ${id}`, ...fetch1, ...wanted.map(f => `get '${f.name}' ${f.size} ${f.sha256} || exit 1`),
    'unset LLAMA_ARG_HF_REPO LLAMA_ARG_HF_FILE LLAMA_ARG_MODEL_URL LLAMA_ARG_MODEL', `exec /app/llama-server ${args.join(' ')}`].join('\n');
}

function groupDefinition() {
  return {
    name: CFG.group, autostart_policy: false,
    container: {
      command: ['sh', '-c', script(CFG.defaultModel)],
      image: 'ghcr.io/ggml-org/llama.cpp:server-cuda', image_caching: true, priority: 'low',
      resources: { cpu: 8, memory: 61440, shm_size: 2048, storage_amount: 268435456000, gpu_classes: ['a5db5c50-cbcb-4596-ae80-6a0c8090d80f'] },
    },
    replicas: 1, restart_policy: 'always',
    networking: { auth: true, protocol: 'http', port: 8080, client_request_timeout: 100000, server_response_timeout: 100000, single_connection_limit: false, load_balancer: 'least_number_of_connections' },
    // the files are fetched before the engine opens its port, so the first check has to wait that long
    startup_probe: startupProbe(),
    liveness_probe: { tcp: { port: 8080 }, initial_delay_seconds: 0, period_seconds: 10, timeout_seconds: 30, success_threshold: 1, failure_threshold: 3 },
    readiness_probe: { http: { path: '/health', port: 8080, scheme: 'http', headers: [] }, initial_delay_seconds: 0, period_seconds: 3, timeout_seconds: 2, success_threshold: 1, failure_threshold: 3 },
  };
}

// ---- running time, so a bug or a flood cannot run up a bill ----
const today = () => new Date().toISOString().slice(0, 10);
function usedToday() { return readJson(USAGE, {})[today()] || 0; }
function addUsage(seconds) {
  const all = readJson(USAGE, {}), keep = Object.fromEntries(Object.entries(all).slice(-30));
  keep[today()] = (keep[today()] || 0) + seconds;
  try { fs.writeFileSync(USAGE, JSON.stringify(keep)); } catch {}
}
const minutesNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const toMinutes = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const inWindow = () => (CFG.keepAwake || []).some(w => { const a = toMinutes(w.from), b = toMinutes(w.to), n = minutesNow(); return a <= b ? n >= a && n < b : n >= a || n < b; });

// ---- waking and stopping: one change at a time ----
let known = { status: 'unknown', running: 0, dns: '', script: '' }, lastActivity = Date.now(), startedAt = 0, changing = Promise.resolve(), loaded = '';
const exclusive = fn => (changing = changing.catch(() => {}).then(fn));

async function until(check, minutes, what) {
  const end = Date.now() + minutes * 60000;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await sleep(CFG.pollSeconds * 1000);
  }
  throw new Error(`${what} took longer than ${minutes} minutes.`);
}
async function haltGroup() {
  await salad('POST', '/stop');
  await until(async () => asleep(known = await state()), 10, 'Stopping the container group');
  loaded = ''; startedAt = 0;
}
function wake(id) {
  return exclusive(async () => {
    if (usedToday() >= CFG.maxHoursPerDay * 3600) throw new Error('The cloud has reached its limit for today.');
    const wantScript = script(id);
    known = await state();
    if (!asleep(known) && known.script !== wantScript) { say(`Switching the container to ${id}...`); await haltGroup(); }
    if (asleep(known)) {
      // a group made with a short startup check would be killed in the middle of downloading and start over, for ever
      const patch = { ...(known.script !== wantScript ? { container: { command: ['sh', '-c', wantScript] } } : {}), ...(known.startupSeconds < CFG.startupMinutes * 60 - 60 ? { startup_probe: startupProbe() } : {}) };
      if (Object.keys(patch).length) await salad('PATCH', '', patch);
      say(`Starting the container group for ${id}...`);
      await salad('POST', '/start');
      startedAt = Date.now();
    }
    const base = await until(async () => {
      known = await state();
      if (known.status === 'failed') throw new Error('The container group failed to start.');
      if (asleep(known) && Date.now() - startedAt > 90000) throw new Error('The container group was stopped before it was ready.');
      const b = gatewayBase(known);
      return known.status === 'running' && known.running > 0 && await gatewayHealthy(b) ? b : null;
    }, CFG.wakeMinutes, 'Waking the container group');
    loaded = id; startedAt ||= Date.now();
    say(`${id} is ready (${Math.round((Date.now() - (startedAt || Date.now())) / 1000)} s after start).`);
    return base;
  });
}
function sleepNow(why) {
  return exclusive(async () => {
    known = await state();
    if (asleep(known)) return;
    say(`Stopping the container group: ${why}.`);
    await haltGroup();
  });
}

// ---- model files: every file the manifest names must be on the web server the container downloads from ----
let offered = [];
const remoteOk = async f => {
  try { const r = await fetch(`${CFG.modelBase}/${f.name}`, { method: 'HEAD', signal: AbortSignal.timeout(15000) }); return r.ok && Number(r.headers.get('content-length')) === f.size; } catch { return false; }
};
function run(spec, args, { timeout = 3 * 3600 * 1000 } = {}) {
  const [cmd, ...front] = [].concat(spec);   // a command, or [command, ...leading arguments]
  return new Promise(resolve => {
    let out = '', err = '';
    const p = spawn(cmd, [...front, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => p.kill(), timeout);
    p.stdout.on('data', d => { out = (out + d).slice(-4000); });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.on('error', e => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    p.on('close', code => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}
const sha256File = file => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });
const SSH_OPTS = ['-o', 'BatchMode=yes'];
const hostKeyProblem = text => /host key|IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(text);

async function upload(f) {
  const { sshTarget: target, remoteDir: dir } = CFG;
  if (!/^[\w.-]+@[\w.-]+$/.test(target) || !/^\/[\w./-]+$/.test(dir) || !SAFE_NAME.test(f.name)) throw new Error('Upload settings look wrong (sshTarget, remoteDir).');
  const local = path.join(CFG.sourceDir, f.name);
  if (!fs.existsSync(local) || fs.statSync(local).size !== f.size) throw new Error(`${f.name} is not on this machine in the right size.`);
  if (await sha256File(local) !== f.sha256) throw new Error(`${f.name} on this machine does not match the manifest checksum.`);
  say(`Uploading ${f.name} (${(f.size / 1e9).toFixed(1)} GB)...`);
  const put = await run(CFG.scp, [...SSH_OPTS, local, `${target}:.salad-upload.part`]);
  if (hostKeyProblem(put.err)) throw Object.assign(new Error('The web server\'s SSH key does not match. Check this before continuing.'), { stop: true });
  if (put.code !== 0) throw new Error(`Upload of ${f.name} failed: ${put.err.trim().split('\n').pop()}`);
  const fin = await run(CFG.ssh, [...SSH_OPTS, target, `sudo install -o root -g root -m 644 ~/.salad-upload.part ${dir}/${f.name} && rm -f ~/.salad-upload.part && sha256sum ${dir}/${f.name}`]);
  if (hostKeyProblem(fin.err)) throw Object.assign(new Error('The web server\'s SSH key does not match. Check this before continuing.'), { stop: true });
  if (fin.code !== 0 || fin.out.trim().slice(0, 64) !== f.sha256) throw new Error(`${f.name} arrived but did not check out: ${(fin.err || fin.out).trim().split('\n').pop()}`);
  say(`${f.name} uploaded and verified.`);
}
async function checkModels({ fix = true } = {}) {
  const ids = (CFG.models || Object.keys(MANIFEST)).filter(id => MANIFEST[id]?.files?.length);
  const missing = new Map();
  for (const id of ids) for (const f of filesOf(id)) if (!missing.has(f.name) && !(await remoteOk(f))) missing.set(f.name, f);
  if (missing.size) say(`Not on the web server yet: ${[...missing.keys()].join(', ')}`);
  if (missing.size && fix) {
    if (!CFG.sshTarget || !CFG.sourceDir) say('Cannot upload from here (set sshTarget and sourceDir in salad.json, and run this on the PC that has the files).');
    else for (const f of [...missing.values()]) {
      try { await upload(f); if (await remoteOk(f)) missing.delete(f.name); }
      catch (e) { say(e.message); if (e.stop) break; }
    }
  }
  offered = ids.filter(id => filesOf(id).every(f => !missing.has(f.name)));
  say(`Models offered: ${offered.join(', ') || 'none'}`);
  return { offered, missing: [...missing.keys()] };
}

// ---- answering people ----
let busy = false;
const line = [];
function next() {
  if (busy || !line.length) return;
  busy = true;
  line.shift()().catch(() => {}).finally(() => { busy = false; lastActivity = Date.now(); next(); });
}
const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const fail = (res, message) => res.end(`data: ${JSON.stringify({ error: message })}\n\n`);

function answer(res, request, name, model) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.write(': waiting\n\n');
  // keeps the connection open while waiting in line or while the container wakes up
  // (the app shows "Waking up..." for the second kind, so that one says so)
  let waking = false;
  const alive = setInterval(() => res.write(waking ? 'data: {"waking":true}\n\n' : ': waiting\n\n'), 10000);
  const abort = new AbortController();
  res.on('close', () => { clearInterval(alive); abort.abort(); });
  const job = async () => {
    if (abort.signal.aborted) return;
    const from = Date.now();
    lastActivity = Date.now();
    try {
      waking = asleep(known) || loaded !== model;
      if (waking) res.write('data: {"waking":true}\n\n');
      const base = await wake(model);
      waking = false;
      if (abort.signal.aborted) return;
      const r = await fetch(`${base}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(request),
        headers: { 'Content-Type': 'application/json', 'Salad-Api-Key': apiKey() }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TIME_LIMIT)]) });
      clearInterval(alive);
      if (!r.ok) return fail(res, r.status === 400 ? 'This conversation is too long. Start a new chat.' : 'The model could not answer.');
      for await (const chunk of r.body) { lastActivity = Date.now(); res.write(chunk); }
      res.end();
      say(`${name}: ${model} answered in ${Math.round((Date.now() - from) / 1000)} s`);
    } catch (e) {
      clearInterval(alive);
      if (!abort.signal.aborted) say(`${name}: ${model} failed: ${e.message}`);
      if (!abort.signal.aborted) fail(res, /limit for today/.test(e.message) ? 'The cloud has reached its limit for today. Try again tomorrow.' : 'The cloud model could not answer.');
    }
  };
  line.push(job);
  next();
}

function serve(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const from = String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.socket.remoteAddress);
  const name = owner(req, CODES);
  if (!name) {
    const tooMany = over('bad ' + from, 10) | over('bad all', 120);
    return send(res, tooMany ? 429 : 401, { error: tooMany ? 'Too many attempts. Wait a minute.' : 'That access code was not accepted.' });
  }
  // answered from what is already known: asking whether the cloud is up never wakes it
  if (req.method === 'GET' && req.url === '/health') return send(res, offered.length ? 200 : 503, { ready: offered.length > 0, models: offered, loaded: asleep(known) ? null : loaded || null, sleeping: asleep(known), waiting: line.length + (busy ? 1 : 0) });
  // "Stop model" in the app: stop the container group now, unless it is answering someone
  if (req.method === 'POST' && req.url === '/stop') {
    if (over('stop ' + name, 6)) return send(res, 429, { error: 'Too many requests. Wait a minute.' });
    return (async () => {
      for (let i = 0; i < 16 && (busy || line.length); i++) await new Promise(f => setTimeout(f, 500));
      if (busy || line.length) return send(res, 409, { error: 'The model is answering someone right now. Try again in a moment.' });
      try { await sleepNow(name + ' pressed Stop model'); send(res, 200, { ok: true, sleeping: true }); }
      catch (e) { say('Stop failed: ' + e.message); send(res, 500, { error: 'The cloud could not be stopped.' }); }
    })();
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(res, 404, { error: 'Not found.' });
  if (over('code ' + name, PER_MINUTE)) return send(res, 429, { error: 'Too many requests. Wait a minute.' });
  if (line.length >= MAX_QUEUE) return send(res, 429, { error: 'The cloud is busy. Try again in a moment.' });
  const chunks = [];
  let size = 0;
  req.on('data', c => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
  req.on('end', () => {
    let request = null, model = '';
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      request = clean(body);
      model = body.model ?? (offered.includes(CFG.defaultModel) ? CFG.defaultModel : offered[0]);
    } catch {}
    if (!request) return send(res, 400, { error: 'That request could not be read.' });
    if (!offered.includes(model)) return send(res, 404, { error: 'That model is not offered in the cloud.' });
    answer(res, request, name, model);
  });
}

// ---- watching the clock ----
let lastTick = Date.now(), lastLook = 0;
async function tick() {
  const now = Date.now(), passed = Math.round((now - lastTick) / 1000);
  lastTick = now;
  try {
    // an asleep group is only looked at now and then, so the API is not asked every few seconds all night
    if (!asleep(known) || now - lastLook > 5 * 60000 || inWindow()) { known = await state(); lastLook = now; }
    if (!asleep(known)) {
      addUsage(passed);
      startedAt ||= now - 1;
      const idle = now - lastActivity > CFG.idleMinutes * 60000 && !busy && !line.length;
      if (now - startedAt > CFG.maxRunHours * 3600000) await sleepNow(`it has been on for ${CFG.maxRunHours} hours`);
      else if (usedToday() >= CFG.maxHoursPerDay * 3600) await sleepNow('today\'s running time is used up');
      else if (idle && !inWindow()) await sleepNow(`nobody chatted for ${CFG.idleMinutes} minutes`);
    } else if (inWindow() && offered.includes(CFG.defaultModel) && usedToday() < CFG.maxHoursPerDay * 3600 && !line.length) {
      say('Scheduled hours started: waking the container group ahead of time.');
      lastActivity = now;
      wake(CFG.defaultModel).catch(e => say(e.message));
    }
  } catch (e) { say('Could not check the container group: ' + e.message); }
}

module.exports = { script, groupDefinition, checkModels, CFG };

if (require.main === module) {
  const [command, arg] = process.argv.slice(2);
  const finish = p => p.then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
  if (command === 'group') console.log(JSON.stringify(groupDefinition(), null, 2));
  else if (command === 'models') finish(checkModels().then(r => { if (r.missing.length) throw new Error('Some files are still missing.'); }));
  else if (command === 'status') finish(state().then(s => console.log(`${s.status}, ${s.running} running; used today: ${(usedToday() / 3600).toFixed(2)} h of ${CFG.maxHoursPerDay}`)));
  else if (command === 'stop') finish(salad('POST', '/stop').then(() => console.log('Stop requested.')));
  else if (command === 'start') finish(wake(arg || CFG.defaultModel).then(b => console.log('Ready at', b)));
  else {
    if (!CFG.org || !CFG.project) { console.error('Set "org" and "project" in cloud-data/salad.json first.'); process.exit(1); }
    try { apiKey(); } catch (e) { console.error(e.message); process.exit(1); }
    const server = http.createServer(serve);
    server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? 'Something is already listening on that port.' : e.message); process.exit(1); });
    server.listen(CFG.port, CFG.host, async () => {
      say(`Salad connector started on ${CFG.host}:${CFG.port}. Group ${CFG.group}. Running time today: ${(usedToday() / 3600).toFixed(2)} h.`);
      try { known = await state(); lastActivity = Date.now(); say(`Container group is ${known.status}.`); } catch (e) { say('Could not reach Salad: ' + e.message); }
      await checkModels();
      setInterval(() => checkModels().catch(() => {}), 6 * 3600 * 1000);
      setInterval(tick, CFG.pollSeconds * 1000);
    });
    const stop = () => process.exit(0);
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }
}
