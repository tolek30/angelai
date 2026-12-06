// Tests the Salad connector against pretend Salad, gateway, web server and ssh. Nothing real is touched, nothing is billed.
//   node test-salad.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sleep = ms => new Promise(f => setTimeout(f, ms));
let failures = 0;
const check = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) failures++; };
const listen = (handler, port) => new Promise(ok => { const s = http.createServer(handler); s.listen(port, '127.0.0.1', () => ok(s)); });

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'salad-test-'));
const HOME = path.join(T, 'home'), WEB = path.join(T, 'web'), SRC = path.join(T, 'src'), STAGE = path.join(T, 'stage');
for (const d of [HOME, WEB, SRC, STAGE]) fs.mkdirSync(d, { recursive: true });
const A = Buffer.from('model-a-contents'), P = Buffer.from('projector'), B = Buffer.from('model-b!');
const MANIFEST = { m1: { files: [{ name: 'a.gguf', size: A.length, sha256: sha(A) }, { name: 'p.gguf', size: P.length, sha256: sha(P) }] },
  m2: { files: [{ name: 'b.gguf', size: B.length, sha256: sha(B) }] } };
fs.writeFileSync(path.join(T, 'manifest.json'), JSON.stringify(MANIFEST));
fs.writeFileSync(path.join(SRC, 'a.gguf'), A); fs.writeFileSync(path.join(SRC, 'p.gguf'), P); fs.writeFileSync(path.join(SRC, 'b.gguf'), B);
fs.writeFileSync(path.join(WEB, 'a.gguf'), 'short');   // wrong size: must be replaced
fs.writeFileSync(path.join(WEB, 'b.gguf'), B);         // already fine
const CODE = 'ah-testcode-1234567890';
fs.writeFileSync(path.join(HOME, 'codes.json'), JSON.stringify([{ name: 'tester', hash: sha(CODE), made: '2026-01-01' }]));
fs.writeFileSync(path.join(HOME, 'salad.key'), 'test-key\n');

// fake ssh and scp: scp puts the file in a staging folder, ssh "installs" it into the web folder and prints its checksum
fs.writeFileSync(path.join(T, 'fake-scp.js'), `const fs=require('fs');const a=process.argv.slice(2).filter(x=>x!=='-o'&&x!=='BatchMode=yes');fs.copyFileSync(a[0],${JSON.stringify(STAGE)}+'/part');`);
fs.writeFileSync(path.join(T, 'fake-ssh.js'), `const fs=require('fs'),c=require('crypto'),p=require('path');const cmd=process.argv[process.argv.length-1];const dest=/sha256sum (\\S+)$/.exec(cmd)[1];
const name=p.basename(dest);fs.copyFileSync(${JSON.stringify(STAGE)}+'/part',${JSON.stringify(WEB)}+'/'+name);console.log(c.createHash('sha256').update(fs.readFileSync(${JSON.stringify(WEB)}+'/'+name)).digest('hex')+'  '+dest);`);

const sal = { status: 'stopped', gets: 0, script: '', calls: [], badKey: 0, threshold: 200, period: 3 };
const log = [];
const API = '/organizations/o/projects/p/containers/g';
(async () => {
  const salad = await listen((req, res) => {
    if (req.headers['salad-api-key'] !== 'test-key') { sal.badKey++; res.writeHead(401); return res.end('{}'); }
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (!req.url.startsWith(API)) return send(404, {});
      const tail = req.url.slice(API.length);
      sal.calls.push(req.method + ' ' + (tail || '/'));
      if (req.method === 'GET') {
        if (sal.status === 'deploying' && ++sal.gets >= 3) sal.status = 'running';
        return send(200, { current_state: { status: sal.status, instance_status_counts: { running_count: sal.status === 'running' ? 1 : 0 } }, networking: { dns: 'fake.salad.cloud' }, container: { command: ['sh', '-c', sal.script] }, startup_probe: { failure_threshold: sal.threshold, period_seconds: sal.period, initial_delay_seconds: 0 } });
      }
      if (tail === '/start') { sal.status = 'deploying'; sal.gets = 0; return send(202, {}); }
      if (tail === '/stop') { sal.status = 'stopped'; return send(202, {}); }
      if (req.method === 'PATCH') {
        if (!/merge-patch/.test(req.headers['content-type'] || '') || sal.status !== 'stopped') return send(409, { detail: 'not stopped' });
        const body = JSON.parse(Buffer.concat(chunks)); if (body.container) sal.script = body.container.command[2]; if (body.startup_probe) { if (body.startup_probe.failure_threshold > 20 || body.startup_probe.period_seconds > 120) return send(400, { detail: 'out of range' }); sal.threshold = body.startup_probe.failure_threshold; sal.period = body.startup_probe.period_seconds; } return send(200, {});
      }
      send(404, {});
    });
  }, 18701);
  const gateway = await listen((req, res) => {
    if (req.headers['salad-api-key'] !== 'test-key') { res.writeHead(401); return res.end(); }
    if (req.url === '/health') { res.writeHead(200); return res.end('{"status":"ok"}'); }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const m = /model: (\S+)/.exec(sal.script)?.[1];
      for (const t of ['Hello', ' from ', String(m)]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(404); res.end();
  }, 18702);
  const web = await listen((req, res) => {
    const f = path.join(WEB, path.basename(req.url));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Length': fs.statSync(f).size }); res.end();
  }, 18703);

  const settings = { org: 'o', project: 'p', group: 'g', api: 'http://127.0.0.1:18701', gateway: 'http://127.0.0.1:18702', port: 18700, modelBase: 'http://127.0.0.1:18703',
    defaultModel: 'm1', pollSeconds: 1, wakeMinutes: 1, idleMinutes: 0.05, maxRunHours: 12, maxHoursPerDay: 10,
    sshTarget: 'u@h', remoteDir: '/var/www/x', sourceDir: SRC, scp: [process.execPath, path.join(T, 'fake-scp.js')], ssh: [process.execPath, path.join(T, 'fake-ssh.js')] };
  fs.writeFileSync(path.join(HOME, 'salad.json'), JSON.stringify(settings));
  const child = spawn(process.execPath, [path.join(__dirname, 'salad.js')], { env: { ...process.env, AH_CLOUD_HOME: HOME, AH_MANIFEST: path.join(T, 'manifest.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => log.push(...String(d).split('\n').filter(Boolean)));
  child.stderr.on('data', d => log.push('ERR ' + d));
  const said = re => log.some(l => re.test(l));
  const ask = async (model, code = CODE) => {
    const r = await fetch('http://127.0.0.1:18700/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + code, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }) });
    const raw = await r.text();
    const said = raw.split('\n').filter(l => l.startsWith('data: {')).map(l => { try { const j = JSON.parse(l.slice(6)); return j.error ? '[error: ' + j.error + ']' : j.choices?.[0]?.delta?.content || ''; } catch { return ''; } }).join('');
    return { status: r.status, raw, text: said };
  };
  const health = async () => { const r = await fetch('http://127.0.0.1:18700/health', { headers: { Authorization: 'Bearer ' + CODE } }); return { status: r.status, body: await r.json() }; };
  try {
    for (let i = 0; i < 100 && !said(/Models offered/); i++) await sleep(200);

    // 1. startup model check: a.gguf has the wrong size and p.gguf is missing -> both uploaded and verified
    check(said(/Not on the web server yet: a\.gguf, p\.gguf/), 'startup check finds the wrong-size and the missing file');
    check(said(/a\.gguf uploaded and verified/) && said(/p\.gguf uploaded and verified/), 'both are uploaded and checked against the manifest checksum');
    check(fs.readFileSync(path.join(WEB, 'a.gguf')).equals(A) && fs.readFileSync(path.join(WEB, 'p.gguf')).equals(P), 'web folder now holds the exact files');
    check(said(/Models offered: m1, m2/), 'both models are offered once uploaded');

    // 2. asking whether the cloud is up must not wake it
    const h = await health();
    check(h.status === 200 && h.body.sleeping === true && h.body.models.join() === 'm1,m2', 'health answers while asleep and lists the models');
    check(!sal.calls.includes('POST /start'), 'health did not start the group');
    check((await fetch('http://127.0.0.1:18700/health', { headers: { Authorization: 'Bearer nope-nope-nope-1' } })).status === 401, 'a wrong code is refused');

    // 3. a chat wakes it: patch the command, start, wait, then stream the answer
    const t0 = Date.now();
    const a = await ask('m1');
    check(/: waiting/.test(a.raw) && /data: \{"waking":true\}/.test(a.raw) && a.text === 'Hello from m1', `a chat while asleep says it is waking, wakes the group and streams the answer (${Math.round((Date.now() - t0) / 1000)} s)`);
    check(sal.calls.indexOf('PATCH /') >= 0 && sal.calls.indexOf('PATCH /') < sal.calls.indexOf('POST /start'), 'the command was set before the start');
    check(/get 'a\.gguf' 16 [0-9a-f]{64}/.test(sal.script) && /exec \/app\/llama-server -m "\$D\/a\.gguf"/.test(sal.script) && /--mmproj "\$D\/p\.gguf"/.test(sal.script), 'the command downloads, verifies and runs the right files');
    check(sal.calls.filter(c => c === 'POST /start').length === 1, 'started exactly once');
    check(sal.threshold * sal.period >= 1500 && sal.threshold <= 20 && sal.period <= 120, `a too-short startup check was widened to what Salad allows (${sal.threshold} x ${sal.period} s) before starting`);

    // 4. a second chat while it is awake needs no start; another model switches
    const b = await ask('m1');
    check(b.text === 'Hello from m1' && sal.calls.filter(c => c === 'POST /start').length === 1, 'a second chat reuses the running group');
    const c = await ask('m2');
    check(c.text === 'Hello from m2' && sal.calls.filter(x => x === 'POST /stop').length === 1 && sal.calls.filter(x => x === 'POST /start').length === 2, 'asking for another model stops, re-sets the command and restarts');
    // "Stop model": puts the group to sleep at once, needs a valid code, and the next chat wakes it again
    const noCode = await fetch('http://127.0.0.1:18700/stop', { method: 'POST', headers: { Authorization: 'Bearer nope-nope-nope-1' } });
    check(noCode.status === 401 && sal.status !== 'stopped', 'Stop model with a wrong code does nothing');
    const stopped = await fetch('http://127.0.0.1:18700/stop', { method: 'POST', headers: { Authorization: 'Bearer ' + CODE } });
    check(stopped.status === 200 && sal.status === 'stopped' && said(/pressed Stop model/) && (await health()).body.sleeping === true, 'Stop model puts the group to sleep and health says so');
    const again = await ask('m2');
    check(again.text === 'Hello from m2' && sal.status !== 'stopped', 'a chat after Stop model wakes it again');
    check((await ask('nonexistent')).status === 404, 'an unknown model is refused');

    // 5. idle stop
    for (let i = 0; i < 60 && sal.status !== 'stopped'; i++) await sleep(500);
    check(sal.status === 'stopped' && said(/nobody chatted/), 'it stops by itself after the quiet time');
    check(sal.badKey === 0, 'every call to Salad carried the key');
    check(!log.some(l => /test-key/.test(l)), 'the API key never appears in the output');

    // 6. daily limit
    child.kill(); await sleep(500);
    fs.writeFileSync(path.join(HOME, 'salad-usage.json'), JSON.stringify({ [new Date().toISOString().slice(0, 10)]: 11 * 3600 }));
    const before = sal.calls.filter(x => x === 'POST /start').length;
    log.length = 0;
    const child2 = spawn(process.execPath, [path.join(__dirname, 'salad.js')], { env: { ...process.env, AH_CLOUD_HOME: HOME, AH_MANIFEST: path.join(T, 'manifest.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
    child2.stdout.on('data', d => log.push(...String(d).split('\n').filter(Boolean)));
    for (let i = 0; i < 100 && !said(/Models offered/); i++) await sleep(200);
    const d = await ask('m1');
    check(/limit for today/.test(d.text) && sal.calls.filter(x => x === 'POST /start').length === before, 'over the daily limit it refuses and does not start the group');
    child2.kill();
  } catch (e) { console.log('FAIL test crashed:', e.stack); failures++; }
  child.kill(); salad.close(); gateway.close(); web.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  if (failures) console.log(log.slice(-15).join('\n'));
  process.exit(failures ? 1 : 0);
})();
