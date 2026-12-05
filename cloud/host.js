// Cloud mode host: lets people with an access code use the models on this PC.
//   node host.js              start hosting
//   node host.js add <name>   make an access code (shown once)
//   node host.js list         show who has a code
//   node host.js remove <name>
// Only this PC's own address listens. The outside world arrives through an SSH tunnel to the
// web server, set in cloud-data\config.json beside the source folder: {"tunnel": "user@host"}.
// Messages and replies are never written to disk or to the console.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DATA = path.join(process.env.APPDATA, 'AngelHostingAI');
// kept outside AppData: packaged Windows apps get a private copy of it, so two windows could see different codes
const HOME = path.resolve(__dirname, '..', '..', 'cloud-data');
const CODES = path.join(HOME, 'codes.json');
const MODELS = path.join(DATA, 'models');
const SERVER = path.join(process.env.LOCALAPPDATA, 'Programs', 'angelhosting-ai', 'resources', 'llama', 'llama-server.exe');
const PORT = Number(process.env.AH_CLOUD_PORT) || 8787, ENGINE = PORT + 1;
const MAX_BODY = 12 * 1024 * 1024, MAX_QUEUE = 4, PER_MINUTE = 90, TIME_LIMIT = 10 * 60 * 1000;

fs.mkdirSync(HOME, { recursive: true });
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const hash = code => crypto.createHash('sha256').update(code).digest('hex');
const codes = () => readJson(CODES, []);
const say = text => console.log(`${new Date().toLocaleTimeString()}  ${text}`);

// ---- access codes: only their fingerprints are stored ----
function manage(command, name) {
  const list = codes();
  if (command === 'list') return console.log(list.length ? list.map(c => `${c.name}  (made ${c.made})`).join('\n') : 'No access codes yet.');
  if (!name) return console.log('Give a name, for example: node host.js add sam');
  const rest = list.filter(c => c.name !== name);
  if (command === 'remove') {
    fs.writeFileSync(CODES, JSON.stringify(rest, null, 1));
    return console.log(rest.length < list.length ? `Removed ${name}. The code stops working at once.` : `No code called ${name}.`);
  }
  if (rest.length < list.length) return console.log(`${name} already has a code. Remove it first to make a new one.`);
  const code = 'ah-' + crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(CODES, JSON.stringify([...list, { name, hash: hash(code), made: new Date().toISOString().slice(0, 10) }], null, 1));
  console.log(`Access code for ${name} (shown only now):\n\n  ${code}\n`);
}

// ---- who is asking ----
function owner(req) {
  const code = /^Bearer (\S{10,100})$/.exec(req.headers.authorization || '')?.[1];
  if (!code) return null;
  const print = Buffer.from(hash(code));
  return codes().find(c => crypto.timingSafeEqual(Buffer.from(c.hash), print))?.name || null;
}
const recent = new Map();   // key -> times of the last minute
function over(key, limit) {
  const now = Date.now(), times = (recent.get(key) || []).filter(t => now - t < 60000);
  times.push(now); recent.set(key, times);
  return times.length > limit;
}

// ---- only known fields reach the engine, and pictures must be inside the request ----
function clean(body) {
  if (!body || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 120) return null;
  const messages = [];
  for (const m of body.messages) {
    if (!m || !['system', 'user', 'assistant', 'tool'].includes(m.role)) return null;
    let content = m.content ?? '';
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string') continue;
        // a web address here would make this PC fetch it
        if (part?.type === 'image_url' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(part.image_url?.url || '')) continue;
        return null;
      }
    } else if (typeof content !== 'string') return null;
    // the agent's own tool calls and their results travel with the conversation
    const turn = { role: m.role, content };
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      if (m.tool_calls.length > 10 || !m.tool_calls.every(c => typeof c?.function?.name === 'string' && typeof c.function.arguments === 'string')) return null;
      turn.tool_calls = m.tool_calls.map(c => ({ id: String(c.id), type: 'function', function: { name: c.function.name, arguments: c.function.arguments } }));
    }
    if (m.role === 'tool') turn.tool_call_id = String(m.tool_call_id);
    messages.push(turn);
  }
  const out = { messages, stream: true, chat_template_kwargs: { enable_thinking: false } };
  for (const [key, min, max] of [['temperature', 0, 1.5], ['top_p', 0, 1], ['top_k', 0, 200], ['min_p', 0, 1], ['max_tokens', 1, 4096],
    ['repeat_penalty', 0.8, 1.5], ['frequency_penalty', 0, 1], ['presence_penalty', 0, 1]])
    if (Number.isFinite(body[key])) out[key] = Math.min(max, Math.max(min, body[key]));
  out.max_tokens ??= 1024;
  if (Array.isArray(body.tools) && body.tools.length && body.tools.length <= 40) out.tools = body.tools;
  return out;
}

// ---- the engine: one model in memory at a time, swapped when another is asked for ----
const MANIFEST = readJson(path.join(__dirname, '..', 'app', 'electron', 'manifest.json'), {});
const filesOf = id => (MANIFEST[id]?.files || []).map(f => path.join(MODELS, f.name));
const available = () => Object.keys(MANIFEST).filter(id => filesOf(id).every(f => fs.existsSync(f)));
const engineKey = crypto.randomBytes(24).toString('hex');
let engine = null, closing = false;   // engine: { id, proc, ready }
async function stopEngine() {
  const old = engine;
  engine = null;
  if (old && old.proc.exitCode === null) { const gone = new Promise(f => old.proc.once('exit', f)); old.proc.kill(); await gone; }
}
// only ever called from the line below, so two loads cannot overlap
async function use(id) {
  if (engine?.id === id && engine.ready && engine.proc.exitCode === null) return;
  await stopEngine();
  const [model, projector] = filesOf(id), from = Date.now();
  const args = ['-m', model, '--host', '127.0.0.1', '--port', String(ENGINE), ...(MANIFEST[id].args || (id.startsWith('cherub') ? ['-c', '16384'] : ['-c', '8192', '-ngl', '99'])),
    '--parallel', '1', '--jinja', '--no-webui', ...(projector ? ['--mmproj', projector, '--image-max-tokens', '1024'] : []),
    ...(MANIFEST[id].draft ? ['--spec-type', 'draft-mtp', '-md', path.join(MODELS, MANIFEST[id].draft), '--spec-draft-n-max', '3'] : [])];
  say(`Loading ${id}...`);
  const mine = engine = { id, ready: false, proc: spawn(SERVER, args, { stdio: 'ignore', windowsHide: true, env: { ...process.env, LLAMA_API_KEY: engineKey } }) };
  let failed = '';
  mine.proc.on('error', e => { failed = e.message; });
  mine.proc.on('exit', code => { failed ||= 'exit ' + code; mine.ready = false; if (engine === mine && !closing) say(`${id} stopped (${code}). It loads again on the next request.`); });
  while (!failed && Date.now() - from < 180000) {
    try { if ((await fetch(`http://127.0.0.1:${ENGINE}/health`)).ok) { mine.ready = true; say(`${id} is loaded (${Math.round((Date.now() - from) / 1000)} s).`); return; } } catch {}
    await new Promise(f => setTimeout(f, 500));
  }
  await stopEngine();
  throw new Error(`${id} did not load: ${failed || 'took too long'}`);
}

// ---- one answer at a time, a short line behind it ----
let busy = false;
const line = [];
function next() {
  if (busy || !line.length) return;
  busy = true;
  line.shift()().catch(() => {}).finally(() => { busy = false; next(); });
}

const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const fail = (res, message) => res.end(`data: ${JSON.stringify({ error: message })}\n\n`);

function answer(res, request, name, model) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.write(': waiting\n\n');
  // keeps the connection open while waiting in line
  const alive = setInterval(() => res.write(': waiting\n\n'), 15000);
  const abort = new AbortController();
  res.on('close', () => { clearInterval(alive); abort.abort(); });
  const job = async () => {
    if (abort.signal.aborted) return;
    const from = Date.now();
    try {
      await use(model);
      if (abort.signal.aborted) return;
      const r = await fetch(`http://127.0.0.1:${ENGINE}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(request),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + engineKey }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TIME_LIMIT)]) });
      clearInterval(alive);
      if (!r.ok) return fail(res, r.status === 400 ? 'This conversation is too long. Start a new chat.' : 'The model could not answer.');
      for await (const chunk of r.body) res.write(chunk);
      res.end();
      say(`${name}: ${model} answered in ${Math.round((Date.now() - from) / 1000)} s`);
    } catch (e) {
      clearInterval(alive);
      if (!abort.signal.aborted) say(`${name}: ${model} failed: ${e.message}`);
      if (!abort.signal.aborted) fail(res, 'The cloud model could not answer.');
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
  const name = owner(req);
  if (!name) {
    if (req.headers.authorization) say(`Refused an unknown access code. ${codes().length} code(s) in ${CODES}`);
    const tooMany = over('bad ' + from, 10) | over('bad all', 120);
    return send(res, tooMany ? 429 : 401, { error: tooMany ? 'Too many attempts. Wait a minute.' : 'That access code was not accepted.' });
  }
  const models = available();
  if (req.method === 'GET' && req.url === '/health') return send(res, models.length ? 200 : 503, { ready: models.length > 0, models, loaded: engine?.ready ? engine.id : null, waiting: line.length + (busy ? 1 : 0) });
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
      // apps from before there was a choice send no model and mean Cherub
      model = body.model ?? (available().includes('cherub-0.6') ? 'cherub-0.6' : 'cherub-0.5');
    } catch {}
    if (!request) return send(res, 400, { error: 'That request could not be read.' });
    if (!models.includes(model)) return send(res, 404, { error: 'That model is not offered in the cloud.' });
    answer(res, request, name, model);
  });
}

// ---- the way in from outside ----
let tunnel = null;
function openTunnel(target) {
  let problem = '';
  tunnel = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
    '-R', `127.0.0.1:${PORT}:127.0.0.1:${PORT}`, target], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  tunnel.stderr.on('data', d => { problem = (problem + d).slice(-400); });
  tunnel.on('error', e => say('Could not start ssh: ' + e.message));
  tunnel.on('exit', () => {
    if (closing) return;
    // a changed host key is for a person to look at, never to get around
    if (/host key|IDENTIFICATION HAS CHANGED/i.test(problem)) return say('The tunnel stopped: the web server\'s SSH key does not match. Check this before continuing.\n' + problem.trim());
    say('The tunnel closed' + (problem.trim() ? ': ' + problem.trim().split('\n').pop() : '') + '. Trying again in 10 s.');
    setTimeout(() => openTunnel(target), 10000);
  });
}

module.exports = { clean };

if (require.main === module) {
  const [command, name] = process.argv.slice(2);
  if (['add', 'list', 'remove'].includes(command)) manage(command, name);
  else {
    const server = http.createServer(serve);
    server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? 'Cloud hosting is already running.' : e.message); process.exit(1); });
    server.listen(PORT, '127.0.0.1', () => {
      say(`Cloud host started. ${codes().length} access code(s). Close this window to stop.`);
      say('Models offered: ' + (available().join(', ') || 'none found'));
      // Cherub is loaded ahead, as the one most asked for
      const first = ['cherub-0.6', 'cherub-0.5'].find(id => available().includes(id));
      if (first) { line.push(() => use(first).catch(e => say(e.message))); next(); }
      const target = readJson(path.join(HOME, 'config.json'), {}).tunnel;
      if (target) openTunnel(target); else say('No tunnel set: only this PC can connect.');
    });
    const stop = () => { closing = true; engine?.proc.kill(); tunnel?.kill(); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop);
  }
}
