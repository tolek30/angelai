// Local connectors: MCP servers that run as programs on this computer and talk over their input and output.
// Starting a program is powerful, so every one is shown to the user in a Windows dialog before it is added.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');

const MAX = 8 * 1024 * 1024;
const npx = (...rest) => ['cmd.exe', '/d', '/c', 'npx', '-y', ...rest];

// the commands live here, not in the page: the page can only name one of them
const PRESETS = {
  roblox: { name: 'Roblox Studio', command: () => ['cmd.exe', '/d', '/c', path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'mcp.bat')],
    missing: () => !fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'mcp.bat')) && 'Install or update Roblox Studio first, then try again.' },
  files: { name: 'Files', folder: true, command: folder => npx('@modelcontextprotocol/server-filesystem', folder), needs: 'npx' },
  playwright: { name: 'Browser (Playwright)', command: () => npx('@playwright/mcp@latest'), needs: 'npx' },
  devtools: { name: 'Chrome DevTools', command: () => npx('chrome-devtools-mcp@latest'), needs: 'npx' },
  memory: { name: 'Memory', command: () => npx('@modelcontextprotocol/server-memory'), needs: 'npx' },
  thinking: { name: 'Step by step thinking', command: () => npx('@modelcontextprotocol/server-sequential-thinking'), needs: 'npx' },
  blender: { name: 'Blender', command: () => ['cmd.exe', '/d', '/c', 'uvx', 'blender-mcp'], needs: 'uvx',
    ready: async (port = 9876) => !await listening(port) && 'Blender is not connected. Open Blender, tick "MCP for Blender" under Edit > Preferences > Add-ons, then press N in the 3D view and press "Connect to MCP server" in the MCP for Blender tab.' },
};

const listening = port => new Promise(done => {
  const s = net.connect({ port, host: 'localhost' });
  const end = yes => { s.destroy(); done(yes); };
  s.setTimeout(1500, () => end(false));
  s.on('connect', () => end(true));
  s.on('error', () => end(false));
});

const NEEDS = { npx: 'This needs Node.js installed (nodejs.org).', uvx: 'This needs uv installed (docs.astral.sh/uv).' };
const onPath = name => (process.env.PATH || '').split(path.delimiter).some(dir => ['.exe', '.cmd', '.bat'].some(ext => dir && fs.existsSync(path.join(dir, name + ext))));
// characters that would let a command line start a second command
const unsafe = text => /[&|<>^%!"\r\n]/.test(text);

// a typed command line, split at spaces but not inside quotes
function split(line) {
  const parts = (String(line).trim().match(/"[^"]*"|[^\s"]+/g) || []).map(p => p.replace(/^"|"$/g, ''));
  if (!parts.length) throw new Error('Type the command that starts the server.');
  if (parts.some(unsafe)) throw new Error('Leave out these characters: & | < > ^ % ! and stray quotes.');
  return /\.exe$/i.test(parts[0]) ? parts : ['cmd.exe', '/d', '/c', ...parts];
}

const running = new Map();   // id -> { child, session, waiting }
let started = 0;

function stop(id) {
  const r = running.get(id);
  if (!r) return;
  running.delete(id);
  // the whole tree: cmd starts node, which would otherwise stay behind
  if (process.platform === 'win32' && r.child.pid) spawn('taskkill', ['/pid', String(r.child.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
  else r.child.kill();
}
const stopAll = () => { for (const id of [...running.keys()]) stop(id); };

function start(id, command) {
  const child = spawn(command[0], command.slice(1), { windowsHide: true, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'],
    // uv (Blender) trusts only its own certificates unless told to use Windows', which an antivirus or proxy relies on
    env: { ...process.env, UV_SYSTEM_CERTS: '1', UV_NATIVE_TLS: '1' } });
  const r = { child, session: 'local-' + ++started, waiting: new Map(), said: '' };
  let rest = '';
  const end = why => {
    if (running.get(id) === r) running.delete(id);
    for (const w of r.waiting.values()) w.fail(new Error(why + (r.said ? ' It said: ' + r.said.trim().split('\n').pop().slice(0, 200) : '')));
    r.waiting.clear();
  };
  child.on('error', () => end('The program could not be started.'));
  child.on('exit', () => end('The program stopped.'));
  child.stdin.on('error', () => {});
  child.stderr.on('data', d => { r.said = (r.said + d).slice(-2000); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
    rest += d;
    if (rest.length > MAX) { stop(id); return end('The program sent too much at once.'); }
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.method && m.id !== undefined) {
        // a question from the server: only "are you there" is answered
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(m.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not supported' } }) }) + '\n');
      } else if (r.waiting.has(m.id)) { r.waiting.get(m.id).done(line); r.waiting.delete(m.id); }
    }
  });
  running.set(id, r);
  return r;
}

// the same shape of answer as a server on the internet gives
async function send(id, command, body, session, limit = 180000) {
  const m = JSON.parse(body);
  let r = running.get(id);
  if (m.method !== 'initialize' && (!r || r.session !== session)) return { status: 404, type: 'application/json', session: '', text: '' };
  if (m.method === 'initialize') { stop(id); r = start(id, command); }
  if (m.id === undefined) { r.child.stdin.write(body + '\n'); return { status: 202, type: 'application/json', session: r.session, text: '' }; }
  const text = await new Promise((done, fail) => {
    const timer = setTimeout(() => { r.waiting.delete(m.id); fail(new Error('The program did not answer in time.')); }, limit);
    r.waiting.set(m.id, { done: t => { clearTimeout(timer); done(t); }, fail: e => { clearTimeout(timer); fail(e); } });
    r.child.stdin.write(body + '\n');
  });
  return { status: 200, type: 'application/json', session: r.session, text };
}

module.exports = { PRESETS, NEEDS, onPath, split, unsafe, send, stop, stopAll };
