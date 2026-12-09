// Code mode's access to this PC. Files are reachable only inside folders the user picked in a
// Windows dialog, and every command is shown in a Windows dialog before it runs.
const { app, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '__pycache__', '.venv', 'venv', 'target', '.gradle']);
const SENSITIVE = /(^|[\\/])(\.env(\.[\w-]+)?|id_(rsa|ed25519|ecdsa)|[^\\/]*\.(pem|key|pfx|p12|jks|keystore|pass)|credentials(\.json)?|secrets?\.[\w]+|\.npmrc|\.netrc)$/i;
const MAX_FILE = 400000;

const store = () => path.join(app.getPath('userData'), 'code-folders.json');
const skillsHome = () => path.join(app.getPath('userData'), 'skills');
const folders = () => { try { return JSON.parse(fs.readFileSync(store(), 'utf8')).filter(f => fs.existsSync(f)); } catch { return []; } };
// AUTO is kept here, not in the page: only a Windows dialog the page cannot press turns it on
const autoStore = () => path.join(app.getPath('userData'), 'auto-approve.json');
const isAuto = () => fs.existsSync(autoStore());
const save = list => fs.writeFileSync(store(), JSON.stringify(list, null, 1));

// each folder is known to the model by its name; two with the same name get a number
function named() {
  const seen = {};
  return folders().map(dir => { const base = path.basename(dir); seen[base] = (seen[base] || 0) + 1; return { name: seen[base] > 1 ? `${base}-${seen[base]}` : base, dir }; });
}

const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
// links are followed first, so a link cannot lead out of a folder
function real(file) {
  const rest = [];
  let at = file;
  while (!fs.existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
  return path.join(fs.realpathSync(at), ...rest);
}
function locate(given) {
  const list = named();
  if (!list.length) throw new Error('No folder has been added yet. Ask the user to press "Add folder".');
  let text = String(given || '').trim().replace(/^["'`]+|["'`]+$/g, '');
  let full, root;
  if (path.isAbsolute(text) && !/^[\\/](?![\\/])/.test(text)) full = path.resolve(text);
  else {
    const parts = text.split(/[\\/]+/).filter(p => p && p !== '.');
    root = list.find(f => f.name.toLowerCase() === (parts[0] || '').toLowerCase());
    if (root) parts.shift(); else root = list[0];
    full = path.resolve(root.dir, ...parts);
  }
  full = real(full);
  root = list.find(f => inside(real(f.dir), full));
  if (!root) throw new Error('That is outside the folders the user added.');
  const rel = path.relative(real(root.dir), full).split(path.sep).join('/');
  return { full, rel, shown: rel ? `${root.name}/${rel}` : root.name, root };
}

function text(file) {
  const size = fs.statSync(file).size;
  if (size > MAX_FILE) throw new Error('That file is too large to open.');
  const data = fs.readFileSync(file);
  if (data.subarray(0, 4000).includes(0)) throw new Error('That is not a text file.');
  return data.toString('utf8');
}

// *.js, **/*.js, src/*.{js,ts}, test?.js
function globRe(pattern) {
  const p = String(pattern).trim().replace(/\\/g, '/'), plain = c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') { i++; if (p[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{' && p.indexOf('}', i) > i) { const end = p.indexOf('}', i); re += '(?:' + p.slice(i + 1, end).split(',').map(plain).join('|') + ')'; i = end; }
    else re += plain(c);
  }
  return new RegExp('^' + re + '$', 'i');
}

function* walk(dir, depth = 0) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name) && depth < 6) yield* walk(full, depth + 1); } else yield full;
  }
}

// skills are folders holding a SKILL.md: the user's own, and any inside an added folder
function skills() {
  const homes = [skillsHome(), ...folders().flatMap(f => [path.join(f, '.skills'), path.join(f, '.claude', 'skills')])];
  const found = new Map();
  for (const home of homes) {
    let entries = [];
    try { entries = fs.readdirSync(home, { withFileTypes: true }); } catch {}
    for (const e of entries) {
      const file = path.join(home, e.name, 'SKILL.md');
      if (!e.isDirectory() || found.has(e.name) || !fs.existsSync(file)) continue;
      const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
      const about = /^description:\s*(.+)$/mi.exec(head)?.[1] || head.split('\n').find(l => l.trim() && !/^(---|#|name:)/.test(l)) || '';
      found.set(e.name, { name: e.name, description: about.trim().slice(0, 160), file });
    }
  }
  return [...found.values()].slice(0, 30);
}

const CALLS = {
  folders: () => named(),
  async add(_, win) {
    const pick = await dialog.showOpenDialog(win, { title: 'Add a folder the AI may work in', properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return named();
    const dir = pick.filePaths[0];
    // nothing that holds the whole user or system, and not this app's own settings
    const holds = [os.homedir(), process.env.SystemRoot, process.env.ProgramFiles, process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean);
    if (path.parse(dir).root === dir || holds.some(t => inside(dir, t)) || inside(process.env.SystemRoot || 'C:\\Windows', dir) || inside(app.getPath('userData'), dir))
      return { error: 'Pick a project folder, not a whole drive, your user folder or a system folder.' };
    save([...new Set([...folders(), dir])]);
    return named();
  },
  remove({ dir }) { save(folders().filter(f => f !== dir)); return named(); },
  list({ path: where }) {
    if (!where && named().length > 1) return { text: named().map(f => f.name + '/').join('\n') };
    const at = locate(where), lines = [];
    for (const e of fs.readdirSync(at.full, { withFileTypes: true })) {
      if (e.isDirectory()) lines.push(e.name + '/' + (SKIP.has(e.name) ? '  (skipped)' : ''));
      else lines.push(`${e.name}  ${fs.statSync(path.join(at.full, e.name)).size} bytes`);
    }
    return { text: `${at.shown}/\n${lines.slice(0, 200).join('\n') || '(empty)'}${lines.length > 200 ? '\n...more' : ''}` };
  },
  read({ path: where, allowSensitive }) {
    const at = locate(where);
    if (SENSITIVE.test(at.full) && !allowSensitive) return { sensitive: true, path: at.shown };
    return { path: at.shown, text: text(at.full) };
  },
  // numbered lines, so edits and answers can point at a line; a long file is read in parts
  view({ path: where, offset, limit, budget, allowSensitive }) {
    const at = locate(where);
    if (SENSITIVE.test(at.full) && !allowSensitive) return { sensitive: true, path: at.shown };
    const lines = text(at.full).split('\n');
    if (lines.length > 1 && lines.at(-1) === '') lines.pop();
    if (lines.length === 1 && lines[0] === '') return { path: at.shown, text: '(empty file)' };
    const from = Math.max(1, Math.floor(Number(offset)) || 1), want = Math.min(2000, Math.max(1, Math.floor(Number(limit)) || 400));
    if (from > lines.length) throw new Error(`The file has only ${lines.length} lines.`);
    const room = Math.max(1000, Number(budget) || 9000), rows = [];
    let size = 0, n = from;
    for (; n <= lines.length && n < from + want; n++) {
      const row = String(n).padStart(5) + '\t' + lines[n - 1].replace(/\r$/, '').slice(0, 1500);
      if (rows.length && size + row.length > room) break;
      rows.push(row);
      size += row.length + 1;
    }
    const last = n - 1;
    return { path: at.shown, text: rows.join('\n') + (last < lines.length ? `\n(lines ${from}-${last} of ${lines.length}; continue with offset ${last + 1})` : '') };
  },
  // a regular expression (or plain words) in every file, with optional lines around each hit
  grep({ pattern, path: where, glob, case_sensitive, context, files_only }) {
    const source = String(pattern ?? '');
    if (!source) throw new Error('Give a word, phrase or pattern to search for.');
    const flags = case_sensitive === true || case_sensitive === 'true' ? '' : 'i';
    let re;
    try { re = new RegExp(source, flags); } catch { re = new RegExp(source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); }
    const filter = glob ? globRe(glob) : null, wide = glob && String(glob).includes('/');
    const near = Math.min(5, Math.max(0, Math.floor(Number(context)) || 0));
    const places = where ? [locate(where).full] : named().map(f => f.dir);
    const out = [], counts = new Map();
    let seen = 0, hits = 0, cut = false;
    for (const place of places) {
      const single = fs.existsSync(place) && fs.statSync(place).isFile();
      for (const file of single ? [place] : walk(place)) {
        if (++seen > 5000) { cut = true; break; }
        if (SENSITIVE.test(file)) continue;
        if (filter && !filter.test(wide ? path.relative(place, file).split(path.sep).join('/') : path.basename(file))) continue;
        let body;
        try { body = text(file); } catch { continue; }
        const lines = body.split('\n'), hit = [];
        lines.forEach((line, i) => { if (re.test(line.slice(0, 1000))) hit.push(i); });
        if (!hit.length) continue;
        counts.set(locate(file).shown, hit.length);
        hits += hit.length;
        if (files_only || out.length >= 200) continue;
        const show = new Set();
        for (const i of hit.slice(0, 40)) for (let k = Math.max(0, i - near); k <= Math.min(lines.length - 1, i + near); k++) show.add(k);
        const hitSet = new Set(hit);
        let prev = -2;
        for (const k of [...show].sort((a, b) => a - b)) {
          if (near && prev >= 0 && k > prev + 1) out.push('--');
          out.push(`${locate(file).shown}${hitSet.has(k) ? ':' : '-'}${k + 1}${hitSet.has(k) ? ':' : '-'} ${lines[k].trim().slice(0, 200)}`);
          prev = k;
        }
      }
      if (cut) break;
    }
    if (!counts.size) return { text: 'Nothing found.' };
    if (files_only) return { text: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([f, n]) => `${f} (${n})`).join('\n') };
    return { text: out.slice(0, 250).join('\n') + `\n(${hits} matching lines in ${counts.size} files${cut ? '; stopped after 5000 files' : ''}${out.length > 250 ? '; list cut' : ''})` };
  },
  // files by name pattern such as **/*.js, newest first
  glob({ pattern, path: where }) {
    const p = String(pattern || '').trim();
    if (!p) throw new Error('Give a file pattern such as **/*.js');
    const re = globRe(p), anywhere = !p.includes('/');
    const places = where ? [locate(where).full] : named().map(f => f.dir);
    const found = [];
    let seen = 0;
    for (const place of places) for (const file of walk(place)) {
      if (++seen > 20000) break;
      if (!(anywhere ? re.test(path.basename(file)) : re.test(path.relative(place, file).split(path.sep).join('/')))) continue;
      let time = 0;
      try { time = fs.statSync(file).mtimeMs; } catch {}
      found.push({ file, time });
    }
    found.sort((a, b) => b.time - a.time);
    return { text: found.length ? found.slice(0, 200).map(f => locate(f.file).shown).join('\n') + (found.length > 200 ? `\n...${found.length - 200} more` : '') : 'No files match.' };
  },
  // what the project's owner wrote down about working in it (AGENTS.md or CLAUDE.md at the top of an added folder)
  notes() {
    const out = [];
    for (const f of named()) for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(f.dir, name);
      try {
        if (!fs.statSync(file).isFile() || !inside(real(f.dir), real(file))) continue;
        out.push(`From ${f.name}/${name}:\n` + fs.readFileSync(file, 'utf8').slice(0, 3000));
        break;
      } catch {}
    }
    return { text: out.join('\n\n').slice(0, 6000) };
  },
  search({ query, path: where }) {
    const want = String(query || '').toLowerCase(), hits = [];
    if (!want) throw new Error('Give a word or phrase to search for.');
    const places = where ? [locate(where).full] : named().map(f => f.dir);
    let seen = 0;
    for (const place of places) for (const file of walk(place)) {
      if (++seen > 3000 || hits.length >= 60) break;
      if (SENSITIVE.test(file)) continue;
      let body;
      try { body = text(file); } catch { continue; }
      body.split('\n').forEach((line, i) => { if (hits.length < 60 && line.toLowerCase().includes(want)) hits.push(`${locate(file).shown}:${i + 1}: ${line.trim().slice(0, 160)}`); });
    }
    return { text: hits.join('\n') || 'Nothing found.' };
  },
  // works out what a change would do, without making it
  preview({ path: where, content, find, replace, all }) {
    const at = locate(where);
    if (/(^|\/)\.git(\/|$)/.test(at.rel) || !at.rel) throw new Error('That cannot be written to.');
    const before = fs.existsSync(at.full) ? text(at.full) : null;
    let after = content;
    if (find !== undefined) {
      if (before === null) throw new Error('That file does not exist. Use write_file to create it.');
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      const fit = s => String(s).replace(/\r\n/g, '\n').split('\n').join(eol);
      // the line numbers of read_file are not part of the file
      const bare = s => {
        const rows = String(s ?? '').replace(/\r\n/g, '\n').split('\n'), used = rows.filter(r => r.trim());
        return used.length && used.every(r => /^\s*\d{1,6}\t/.test(r)) ? rows.map(r => r.replace(/^\s*\d{1,6}\t/, '')).join('\n') : String(s ?? '');
      };
      const want = bare(find), put = bare(replace);
      if (!want) throw new Error('Say which text to replace.');
      let spots = [];
      for (let at2 = before.indexOf(fit(want)); at2 >= 0; at2 = before.indexOf(fit(want), at2 + fit(want).length)) spots.push({ at: at2, len: fit(want).length });
      if (!spots.length) {
        // the same lines, apart from spaces at the end of a line
        const loose = new RegExp(want.replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\t]*\\r?\\n'), 'g');
        spots = [...before.matchAll(loose)].map(x => ({ at: x.index, len: x[0].length }));
      }
      if (!spots.length) {
        const first = want.split('\n').find(l => l.trim())?.trim();
        const line = first ? before.split('\n').findIndex(l => l.includes(first)) : -1;
        throw new Error('The text to replace is not in the file.' + (line >= 0
          ? ` Its first line is at line ${line + 1}, but the lines after it are different. Read lines ${Math.max(1, line)} to ${line + 15} and copy them exactly.`
          : ' Read the file and copy the text exactly.'));
      }
      if (spots.length > 1 && all !== true && all !== 'true') {
        const lines = spots.slice(0, 8).map(s => before.slice(0, s.at).split('\n').length);
        throw new Error(`The text to replace appears ${spots.length} times (lines ${lines.join(', ')}). Include more lines around it so only one place matches, or set replace_all to true to change every one.`);
      }
      after = '';
      let pos = 0;
      for (const s of spots) { after += before.slice(pos, s.at) + fit(put); pos = s.at + s.len; }
      after += before.slice(pos);
    }
    if (typeof after !== 'string' || after.length > MAX_FILE) throw new Error('The new content is missing or too large.');
    return { path: at.shown, before, after, sensitive: SENSITIVE.test(at.full) };
  },
  // writes only if the file is still as it was when the change was shown; after = null removes a file this app made
  apply({ path: where, before, after }) {
    const at = locate(where);
    const now = fs.existsSync(at.full) ? text(at.full) : null;
    if (now !== before) throw new Error('The file changed in the meantime, so nothing was written.');
    if (after === null) fs.unlinkSync(at.full);
    else { fs.mkdirSync(path.dirname(at.full), { recursive: true }); fs.writeFileSync(at.full, after); }
    return { path: at.shown };
  },
  async auto({ on }, win) {
    if (!on) { fs.rmSync(autoStore(), { force: true }); return { on: false }; }
    if (isAuto()) return { on: true };
    const answer = await dialog.showMessageBox(win, { type: 'warning', title: 'Turn on AUTO?', message: 'In AUTO the AI does not ask before it acts.',
      detail: 'It can create and change files, run any command on this PC and use your connected services, all without asking. A web page, file or service it reads could try to trick it into doing harm.\n\nIt stays on until you choose another permission.',
      buttons: ['Cancel', 'Turn on AUTO'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) return { on: false };
    fs.writeFileSync(autoStore(), '');
    return { on: true };
  },
  async run({ command, folder, timeout }, win) {
    const at = locate(folder);
    const seconds = Math.min(600, Math.max(5, Math.floor(Number(timeout)) || 120));
    const line = String(command || '').trim();
    if (!line || line.length > 2000) throw new Error('No command, or it is too long.');
    const answer = isAuto() ? { response: 1 } : await dialog.showMessageBox(win, { type: 'warning', title: 'Run a command?', message: 'The AI wants to run this command on your PC:',
      detail: `${line}\n\nIn: ${at.full}\n\nA command can change anything your Windows account can, also outside this folder. Run it only if you understand it.`,
      buttons: ['Do not run', 'Run'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) return { refused: true };
    return new Promise(done => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', line], { cwd: at.full, windowsHide: true });
      let output = '';
      const add = d => { output = (output + d).slice(-12000); };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      const timer = setTimeout(() => { add(`\n(stopped after ${seconds} seconds)`); spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']); }, seconds * 1000);
      child.on('error', e => { clearTimeout(timer); done({ code: -1, output: e.message }); });
      child.on('close', code => { clearTimeout(timer); done({ code, output: output.trim() || '(no output)' }); });
    });
  },
  async open({ path: given }) {
    const at = locate(given);
    if (!fs.existsSync(at.full)) throw new Error('That file is not there.');
    // opening a script or program would run it, so those are only shown in their folder
    if (/\.(html?|txt|md|json|css|csv|log|ya?ml|toml|png|jpe?g|gif|webp|pdf)$/i.test(at.full) && fs.statSync(at.full).isFile()) {
      const problem = await shell.openPath(at.full);
      if (problem) throw new Error(problem);
    } else shell.showItemInFolder(at.full);
    return { path: at.shown };
  },
  skills: () => skills().map(({ name, description }) => ({ name, description })),
  skill({ name }) {
    const found = skills().find(s => s.name.toLowerCase() === String(name || '').toLowerCase());
    if (!found) throw new Error('There is no skill with that name.');
    return { text: fs.readFileSync(found.file, 'utf8').slice(0, 8000) };
  },
  async openSkills() { fs.mkdirSync(skillsHome(), { recursive: true }); await shell.openPath(skillsHome()); return true; },
};

async function call(win, name, args) {
  if (!Object.hasOwn(CALLS, name)) return { error: 'Unknown action.' };
  try { return await CALLS[name](args || {}, win); } catch (e) { return { error: e.message }; }
}
module.exports = { call };
