// The three modes (AngelHosting, Chat, Code) and what Code mode adds to the window.
S.mode = ['host', 'chat', 'code'].includes(S.mode) ? S.mode : 'host';
const canCode = !!window.seraph.code;
if (S.mode === 'code' && !canCode) S.mode = 'host';
S.codePerm = S.codePerm || 'ask';
// replies may now be longer; move the old default along once
if (!S.longer) { Object.values(S.models || {}).forEach(m => { if (m.length === 700) m.length = 1500; }); S.longer = true; save(); }

const MODE = {
  host: { name: 'AngelHosting', tip: 'AngelHosting: your servers and account' },
  chat: { name: 'Chat', tip: 'Chat: a general assistant', icon: 'M8 10h8M8 14h5M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.7A8.4 8.4 0 1 1 21 11.5z', hello: 'What’s on your mind',
    ask: 'Message {m}…', ideas: ['Explain something simply', 'Help me write an email', 'Give me ideas for a story', 'Quiz me on a topic'] },
  code: { name: 'Code', tip: 'Code: works on projects on this PC', icon: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16', hello: 'What shall we build',
    ask: 'Describe what to build or fix…', ideas: ['Explain this project', 'Find bugs in my code', 'Make a simple website', 'Write a Python script that renames my photos'] },
};
const modeOf = c => c.mode || 'host';

// ---- folders and skills ----
let dirs = [], userSkills = [], folderNote = '';
async function folders(action, args) {
  const r = await window.seraph.code(action || 'folders', args);
  folderNote = r?.error || '';
  if (Array.isArray(r)) dirs = r;
  showFolders();
}
async function loadSkills() { if (canCode) { const r = await window.seraph.code('skills'); if (Array.isArray(r)) userSkills = r; } }
function showFolders() {
  let bar = $('folders');
  if (!bar) { bar = el('div'); bar.id = 'folders'; document.querySelector('#form .col').prepend(bar); }
  bar.hidden = S.mode !== 'code';
  const button = (text, tip, fn, cls = 'chip') => { const b = el('button', cls, text); b.type = 'button'; b.title = tip; b.onclick = fn; return b; };
  bar.replaceChildren(...dirs.map(d => { const chip = el('span', 'folder', d.name); chip.title = d.dir; const x = button('✕', 'Take this folder away', () => folders('remove', { dir: d.dir }), 'link'); chip.append(x); return chip; }),
    button(dirs.length ? '+ Folder' : '+ Add folder', 'Choose a folder the AI may work in', () => folders('add')),
    button('Skills', 'Open your skills folder. A skill is a folder with a SKILL.md file in it.', () => window.seraph.code('openSkills')));
  if (folderNote) bar.append(el('span', 'warn', folderNote));
}

// ---- switching ----
function setMode(mode) {
  if (mode === S.mode) return;
  if (run) run.stop();
  S.curBy = S.curBy || {}; S.curBy[S.mode] = S.cur;
  S.mode = mode; S.cur = S.chats.some(c => c.id === S.curBy[mode]) ? S.curBy[mode] : null;
  save(); setAttached(null); render(); $('q').focus();
}
function showModes() {
  let bar = $('modes');
  if (!bar) { bar = el('div'); bar.id = 'modes'; bar.setAttribute('role', 'tablist'); $('new').before(bar); }
  bar.replaceChildren(...Object.entries(MODE).filter(([k]) => k !== 'code' || canCode).map(([k, m]) => {
    const b = el('button', S.mode === k ? 'on' : ''); b.type = 'button'; b.title = m.tip; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', S.mode === k); b.setAttribute('aria-label', m.name);
    if (k === 'host') { const img = el('img'); img.src = document.querySelector('.logo img').src; img.alt = ''; b.append(img); } else b.innerHTML = icon(m.icon);
    b.append(el('span', '', k === 'host' ? 'Hosting' : m.name));
    b.onclick = e => { e.stopPropagation(); setMode(k); };
    return b;
  }));
  document.body.dataset.mode = S.mode;
}

// ---- asking permission inside the chat ----
let pending = null;
function approve(m, card) {
  return new Promise(done => {
    pending = answer => { pending = null; delete m.approval; renderLog(); done(answer); };
    m.approval = card; renderLog(); toEnd(true);
  });
}
// the lines that differ, with a little around them
function diffView(before, after) {
  const a = before === null ? [] : before.split(/\r?\n/), b = after === null ? [] : after.split(/\r?\n/);
  let from = 0, end = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const box = el('pre', 'diff'), line = (cls, text) => box.append(el('span', cls, text + '\n'));
  a.slice(Math.max(0, from - 2), from).forEach(l => line('', '  ' + l));
  const cut = (list, cls, mark) => { list.slice(0, 150).forEach(l => line(cls, mark + l)); if (list.length > 150) line('', `  … ${list.length - 150} more lines`); };
  cut(a.slice(from, a.length - end), 'del', '- ');
  cut(b.slice(from, b.length - end), 'add', '+ ');
  a.slice(a.length - end, a.length - end + 2).forEach(l => line('', '  ' + l));
  return box;
}

// ---- the tools Code and Chat may use ----
async function modeTool(c, m, name, a) {
  const call = async (action, args) => { const r = await window.seraph.code(action, args); if (r?.error) throw new Error(r.error); return r; };
  if (name === 'read_skill') return canCode ? call('skill', { name: a.name }) : { error: 'There is no skill with that name.' };
  if (modeOf(c) !== 'code' || !canCode) return { error: 'Files are only available in Code mode.' };
  if (name === 'list_files') return call('list', { path: a.path });
  if (name === 'search_files') return call('search', { query: a.query, path: a.path });
  if (name === 'read_file') {
    let r = await call('read', { path: a.path });
    if (r.sensitive) {
      if (!await approve(m, { title: 'Read a file that may hold passwords or keys?' + (cloud() ? ' Its content is sent to the cloud host.' : ''), path: r.path, yes: 'Let it read' })) return { error: 'The user did not allow reading this file.' };
      r = await call('read', { path: a.path, allowSensitive: true });
    }
    return { text: r.text || '(empty file)' };
  }
  if (S.codePerm === 'read') return { error: 'Read only mode: nothing may be changed or run.' };
  if (name === 'run_command') {
    const r = await call('run', { command: a.command, folder: a.folder });
    return r.refused ? { error: 'The user chose not to run it.' } : { text: `Exit code ${r.code}\n${r.output}` };
  }
  const change = await call('preview', name === 'write_file' ? { path: a.path, content: a.content } : { path: a.path, find: a.find, replace: a.replace });
  if (change.before === change.after) return { text: 'The file already has exactly that content.' };
  if ((S.codePerm !== 'auto' || change.sensitive) &&
    !await approve(m, { title: change.before === null ? 'Create this file?' : 'Change this file?', path: change.path, before: change.before, after: change.after, yes: change.before === null ? 'Create' : 'Apply' }))
    return { error: 'The user said no to this change. Ask what they want instead.' };
  await call('apply', { path: change.path, before: change.before, after: change.after });
  (m.changes = m.changes || []).push({ path: change.path, before: change.before, after: change.after });
  return { text: (change.before === null ? 'Created ' : 'Updated ') + change.path };
}

// one request in whichever mode the chat belongs to
async function workRun(c, m, messages, io) {
  const mode = modeOf(c), settings = modelSettings();
  const base = { model: m.model.toLowerCase(), version: m.version || version(m.model), messages, think: S.think, ultra: !!S.ultra, web: S.web !== false, ...settings };
  if (mode === 'host') return brain.run({ ...base, account: accountSummary(), agent: !!account && S.consent === 2 }, io);
  await loadSkills();
  if (canCode) await folders();
  const here = () => { if (run?.m !== m) throw new Error('Stopped.'); };
  return modes.run({ ...base, mode, perm: S.codePerm, folders: mode === 'code' ? dirs.map(d => d.name) : [], skills: userSkills },
    { ...io, tool: async (name, a) => { here(); return modeTool(c, m, name, a); } });
}

// ---- saving a code block by hand: works with every model ----
const EXT = { python: 'script.py', py: 'script.py', javascript: 'script.js', js: 'script.js', typescript: 'script.ts', html: 'index.html', css: 'style.css', json: 'data.json', java: 'Main.java', lua: 'script.lua', luau: 'script.luau', bash: 'script.sh', sh: 'script.sh', powershell: 'script.ps1', yaml: 'config.yml', yml: 'config.yml', c: 'main.c', cpp: 'main.cpp', csharp: 'Program.cs', go: 'main.go', rust: 'main.rs', php: 'index.php', markdown: 'README.md', md: 'README.md' };
function saveButtons(node, m) {
  if (!dirs.length) return;
  const text = m.reply || '';
  const blocks = [...text.matchAll(/```([\w+#.-]*)[^\n]*\n([\s\S]*?)```/g)];
  node.querySelectorAll('.text pre').forEach((pre, i) => {
    const block = blocks[i];
    if (!block) return;
    // a file name written just above the block is the best guess
    const above = text.slice(0, block.index).trim().split('\n').slice(-2).join(' ');
    const guess = [...above.matchAll(/[\w./-]+\.\w{1,5}\b/g)].pop()?.[0] || EXT[block[1].toLowerCase()] || 'file.txt';
    const row = el('div', 'saveas'), open = el('button', 'chip', 'Save to file…');
    open.type = 'button';
    open.onclick = () => {
      const name = el('input', 'field'); name.value = `${dirs[0].name}/${guess}`; name.setAttribute('aria-label', 'File to save to');
      const go = el('button', 'primary', 'Save'); go.type = 'button';
      const said = el('span', 'warn');
      let armed = '';
      go.onclick = async () => {
        const r = await window.seraph.code('preview', { path: name.value, content: block[2] });
        if (r.error) return void (said.textContent = r.error);
        if (r.before !== null && armed !== r.path) { armed = r.path; go.textContent = 'Replace file'; return void (said.textContent = 'That file exists. Press again to replace it.'); }
        const done = await window.seraph.code('apply', { path: r.path, before: r.before, after: r.after });
        said.textContent = done.error || 'Saved ' + done.path;
      };
      row.replaceChildren(name, go, said); name.focus();
    };
    row.append(open);
    (pre.closest('.codeblock') || pre).after(row);
  });
}

function decorate() {
  const c = chat();
  if (!run && pending) pending(false);
  if (!c || modeOf(c) === 'host') return;
  const bots = $('log').querySelectorAll('.bot');
  c.msgs.filter(m => !m.me).forEach((m, i) => {
    const node = bots[i];
    if (!node) return;
    const live = run && run.m === m;
    if (m.changes?.length && !live) {
      const list = el('div', 'changed');
      m.changes.forEach(ch => {
        const row = el('details'), head = el('summary', '', `${ch.before === null ? 'Created' : 'Changed'} ${ch.path}`);
        const undo = el('button', 'link', ch.undone ? 'Undone' : 'Undo'); undo.type = 'button'; undo.disabled = !!ch.undone;
        undo.onclick = async e => { e.preventDefault(); const r = await window.seraph.code('apply', { path: ch.path, before: ch.after, after: ch.before }); if (r.error) undo.textContent = r.error; else { ch.undone = true; renderLog(); } };
        head.append(' ', undo); row.append(head, diffView(ch.before, ch.after)); list.append(row);
      });
      node.append(list);
    }
    if (m.approval && live) {
      const card = el('div', 'approval'), ask = m.approval;
      card.append(el('b', '', ask.title), el('div', 'where', ask.path));
      if (ask.after !== undefined) card.append(diffView(ask.before, ask.after));
      const yes = el('button', 'primary', ask.yes), no = el('button', 'ghost', 'No');
      yes.type = no.type = 'button'; yes.onclick = () => pending?.(true); no.onclick = () => pending?.(false);
      card.append(yes, no); node.append(card);
    }
    if (modeOf(c) === 'code' && !live) saveButtons(node, m);
  });
}

// ---- hook into the window ----
const drawLog = renderLog;
renderLog = function () { drawLog(); decorate(); };
const drawComposer = composer;
composer = function () {
  drawComposer();
  if (S.mode === 'host') return;
  const permission = $('left').children[1];
  if (S.mode === 'chat') permission?.remove();
  else permission?.replaceWith(dropdown({ value: S.codePerm, icon: 'shield', label: 'Permission', onChange: v => { S.codePerm = v; save(); },
    options: [['read', 'Read only', 'Looks, never changes anything'], ['ask', 'Ask first', 'Shows each change before making it'], ['auto', 'Auto edits', 'Edits files at once; commands still ask']] }));
};
const drawAll = render;
render = function () {
  drawAll();
  showModes(); showFolders();
  if (S.mode !== 'host') $('q').placeholder = MODE[S.mode].ask.replace('{m}', S.model);
};
const drawStatus = showStatus;
showStatus = function () { drawStatus(); if (S.mode !== 'host') $('q').placeholder = MODE[S.mode].ask.replace('{m}', S.model); };

if (canCode) { folders(); loadSkills(); }
render();
// tells the shell that this version of the pages works
window.seraph.ready?.();
