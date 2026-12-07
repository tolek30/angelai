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
async function loadSkills() { const r = canCode ? await window.seraph.code('skills') : await window.seraph.connectors('installed'); if (Array.isArray(r)) userSkills = r; }
function showFolders() {
  let bar = $('folders');
  if (!bar) { bar = el('div'); bar.id = 'folders'; document.querySelector('#form .col').prepend(bar); }
  bar.hidden = S.mode !== 'code';
  const button = (text, tip, fn, cls = 'chip') => { const b = el('button', cls, text); b.type = 'button'; b.title = tip; b.onclick = fn; return b; };
  bar.replaceChildren(...dirs.map(d => { const chip = el('span', 'folder', d.name); chip.title = d.dir; const x = button('✕', 'Take this folder away', () => folders('remove', { dir: d.dir }), 'link'); chip.append(x); return chip; }),
    button(dirs.length ? '+ Folder' : '+ Add folder', 'Choose a folder the AI may work in', () => folders('add')),
    button('Skills', 'Add skills from the library, or your own', () => openPane('skills')),
    button('Connectors', 'Connect GitHub, Google Drive and other services', () => openPane('connectors')));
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
// the step being run says who allowed it
function allowed(m, by) {
  const step = [...(m.timeline || [])].reverse().find(e => e.k === 'step' && e.ok === undefined);
  if (step) step.perm = by;
}
function approve(m, card) {
  if (S.codePerm === 'all') { allowed(m, 'Allowed by AUTO'); return Promise.resolve(true); }
  return new Promise(done => {
    pending = answer => { pending = null; delete m.approval; allowed(m, answer ? 'You allowed it' : 'You said no'); renderLog(); done(answer); };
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

// what the list under a reply shows; kept after a restart, without the file contents
function summary(ch) {
  const lines = t => t === null || t === '' ? [] : String(t).replace(/\r?\n$/, '').split(/\r?\n/);
  const before = lines(ch.before), after = lines(ch.after), left = new Map();
  for (const l of before) left.set(l, (left.get(l) || 0) + 1);
  let add = 0;
  for (const l of after) { const n = left.get(l); if (n) left.set(l, n - 1); else add++; }
  return { path: ch.path, created: ch.before === null, add, del: before.length - (after.length - add), bytes: new Blob([ch.after || '']).size, undone: !!ch.undone };
}
function changedList(m) {
  const rows = m.changes?.length ? m.changes.map(ch => ({ ...summary(ch), ch })) : m.touched || [];
  if (!rows.length) return null;
  const box = el('div', 'touched');
  const sum = k => rows.reduce((n, r) => n + r[k], 0);
  const head = el('b', '', `${rows.length} file${rows.length === 1 ? '' : 's'} changed `);
  head.append(el('span', 'plus', `+${sum('add')} `), el('span', 'minus', `-${sum('del')}`));
  box.append(head);
  for (const r of rows) {
    const row = el(r.ch ? 'details' : 'div'), top = el(r.ch ? 'summary' : 'div', r.ch ? '' : 'one');
    const size = r.bytes >= 1024 ? (r.bytes / 1024).toFixed(1) + ' KB' : r.bytes + ' B';
    top.append(el('span', 'file', r.path), el('small', '', `${r.undone ? 'Undone' : r.created ? 'New' : 'Edited'}, ${size}`), el('span', 'plus', `+${r.add}`), el('span', 'minus', `-${r.del}`));
    const open = el('button', 'link', 'Open'); open.type = 'button';
    open.onclick = async e => { e.preventDefault(); const x = await window.seraph.code('open', { path: r.path }); if (x?.error) open.textContent = x.error; };
    top.append(open);
    if (r.ch) {
      const undo = el('button', 'link', r.ch.undone ? 'Undone' : 'Undo'); undo.type = 'button'; undo.disabled = !!r.ch.undone;
      undo.onclick = async e => { e.preventDefault(); const x = await window.seraph.code('apply', { path: r.ch.path, before: r.ch.after, after: r.ch.before }); if (x.error) undo.textContent = x.error; else { r.ch.undone = true; m.touched = m.changes.map(summary); save(); renderLog(); } };
      top.append(undo);
    }
    row.append(top);
    if (r.ch) row.append(diffView(r.ch.before, r.ch.after));
    box.append(row);
  }
  return box;
}
// file names the reply mentions open on click
function fileLinks(node, m) {
  const known = (m.touched || []).map(r => r.path.toLowerCase());
  node.querySelectorAll('.text code').forEach(code => {
    if (code.closest('pre')) return;
    const name = code.textContent.trim().replace(/\\/g, '/');
    if (!/^[\w .()\/-]+\.\w{1,6}$/.test(name)) return;
    const low = name.toLowerCase();
    if (!known.some(p => p === low || p.endsWith('/' + low)) && !dirs.some(d => low.startsWith(d.name.toLowerCase() + '/'))) return;
    code.classList.add('filelink'); code.title = 'Open this file';
    code.onclick = async () => { const x = await window.seraph.code('open', { path: name }); if (x?.error) { code.dataset.tip = x.error; code.title = x.error; } };
  });
}

// ---- the tools Code and Chat may use ----
async function modeTool(c, m, name, a) {
  const here = () => { if (run?.m !== m) throw new Error('Stopped.'); };
  const call = async (action, args) => { const r = await window.seraph.code(action, args); if (r?.error) throw new Error(r.error); return r; };
  if (name === 'read_skill') {
    if (canCode) return call('skill', { name: a.name });
    return window.seraph.connectors('read', { name: a.name });
  }
  if (name === 'connector') {
    const { connector, tool, args } = a;
    const notReady = canCode && (await window.seraph.connectors('check', { id: connector.id }))?.problem;
    if (notReady) return { error: notReady };
    if (!await approve(m, { title: `Allow ${connector.name} to run ${tool}?`, path: connector.where + (cloud() ? ' · The result is sent to the cloud host' : ''), detail: JSON.stringify(args, null, 2).slice(0, 4000), yes: 'Allow' }))
      return { error: 'The user did not allow it.' };
    here();
    return modes.call(x => window.seraph.connectors('post', x), connector, tool, args);
  }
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
  // one entry for each file, from how it was before this reply to how it is now
  m.changes = m.changes || [];
  const seen = m.changes.find(x => x.path === change.path && !x.undone);
  if (seen) seen.after = change.after; else m.changes.push({ path: change.path, before: change.before, after: change.after });
  m.touched = m.changes.map(summary);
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
  if (mode === 'code') m.ran = true;
  const offered = base.model === 'seraph' ? [] : await connectorTools(io);
  here();
  return modes.run({ ...base, mode, perm: S.codePerm, folders: mode === 'code' ? dirs.map(d => d.name) : [], skills: userSkills, connectorTools: offered },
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
    if (!live && modeOf(c) === 'code') {
      const list = changedList(m);
      if (list) node.append(list);
      // say so when it talks about a file but none was written
      else if (m.ran && canCode && /\b[\w-]+\/[\w.-]+\.\w{1,5}\b/.test(m.reply || '')) node.append(el('div', 'hint', 'No files were changed by this reply.'));
      if (canCode) fileLinks(node, m);
    }
    if (m.approval && live) {
      const card = el('div', 'approval'), ask = m.approval;
      card.append(el('b', '', ask.title), el('div', 'where', ask.path));
      if (ask.after !== undefined) card.append(diffView(ask.before, ask.after));
      if (ask.detail) card.append(el('pre', 'diff', ask.detail));
      const yes = el('button', 'primary', ask.yes), no = el('button', 'ghost', 'No');
      yes.type = no.type = 'button'; yes.onclick = () => pending?.(true); no.onclick = () => pending?.(false);
      card.append(yes, no); node.append(card);
    }
    if (modeOf(c) === 'code' && !live) saveButtons(node, m);
  });
}

// ---- Settings: plan, connectors and skills ----
const connect = (name, args) => window.seraph.connectors(name, args);
const btn = (text, fn, cls = 'ghost') => { const b = el('button', cls, text); b.type = 'button'; b.onclick = () => fn(b); return b; };
const twice = (text, fn, label) => {
  const b = btn(text, () => {
    if (b.dataset.armed) return fn(b);
    b.dataset.armed = '1'; b.textContent = 'Confirm?';
    setTimeout(() => { delete b.dataset.armed; b.textContent = text; }, 3500);
  }, 'ghost small danger');
  if (label) b.setAttribute('aria-label', label);
  return b;
};
const box = (cls, ...children) => { const d = el('div', cls); d.append(...children.filter(Boolean)); return d; };
// a coloured letter stands in for a logo
const tile = (name, colour) => { const t = el('span', 'tile', name.replace(/^Google /, '')[0].toUpperCase()); t.style.background = colour || '#4b5563'; t.setAttribute('aria-hidden', 'true'); return t; };
const entry = (icon, title, sub, ...side) => box('entry', icon, box('who2', el('b', '', title), sub), box('acts2', ...side));
const redraw = which => { if (tab === which && !$('overlay').hidden) renderSettings(); };
function openPane(which) { tab = which; $('overlay').hidden = false; renderSettings(); }

// the monthly plan: bought and managed on Stripe's own pages, opened in the browser
const PLAN_CARDS = [{ id: 'starter', name: 'Starter', eur: 5, usageEur: 10 }, { id: 'plus', name: 'Plus', eur: 10, usageEur: 20 }, { id: 'pro', name: 'Pro', eur: 20, usageEur: 40 }];
// a Cherub 0.6 reply of about 750 words costs about $0.0028; 1.10 dollars to the euro, rounded down
const replies = eur => { const n = eur * 1.10 / 0.0028, step = 10 ** Math.max(0, String(Math.floor(n)).length - 2); return (Math.floor(n / step) * step).toLocaleString('en'); };
// the same shares the host uses: a week of the month, and a fifth of that for five hours
const weekOf = month => month * 7 / 30.4;
const resetsIn = at => {
  const minutes = Math.max(1, Math.ceil((at - Date.now()) / 60000)), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return days ? `${days} d` + (hours ? ` ${hours} h` : '') : hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
};
function limitRow(name, w) {
  const used = Math.min(100, Math.max(0, 100 * w.used / w.limit)), bar = box('meter', el('i', used >= 80 ? 'low' : ''));
  bar.firstChild.style.width = (used > 0 ? Math.max(1, used) : 0) + '%';
  return box('usedrow', box('top2', el('span', '', name), el('span', '', (used > 0 && used < 1 ? '<1' : Math.floor(used)) + '% used')), bar,
    el('small', '', w.resets ? 'Resets in ' + resetsIn(w.resets) : 'Starts with your next message'));
}
const day = at => new Date(at).toLocaleDateString(S.lang === 'ru' ? 'ru' : 'en', { day: 'numeric', month: 'short', year: 'numeric' });
let billing = null, billingAt = 0, billingNote = '', billingError = '';
async function cloudPost(where, body) {
  const r = await fetch(CLOUD + where, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + S.cloudCode },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof data.error === 'string' ? data.error : r.status === 401 ? 'The access code was not accepted.' : 'The cloud could not do that right now.');
  return data;
}
function loadBilling() {
  if (!S.cloudCode || Date.now() - billingAt < 5000) return;
  billingAt = Date.now();
  cloudPost('/billing').then(data => { billing = data; billingError = ''; }, e => { billing = null; billingError = e.message; }).then(() => redraw('plan'));
}
function planPane(p) {
  loadBilling();
  // a plan given by the host does not stand in the way of buying one
  const now = billing?.current, open = billing?.available, paying = now && !now.gift;
  const pay = async (where, body, b) => {
    b.disabled = true; b.textContent = 'Opening...';
    try { const r = await cloudPost(where, body); if (String(r.url).startsWith('https://')) window.open(r.url, '_blank'); billingNote = 'Finish in your browser. Your plan shows here a moment after paying.'; }
    catch (e) { billingNote = e.message; }
    billingAt = 0; renderSettings();
  };

  const mark = el('span', 'tile');
  mark.innerHTML = icon(I.plan); mark.style.background = 'var(--hi)';
  const head = box('planhead', mark,
    box('who2', el('b', '', now ? now.name + ' plan' : 'Free'),
      el('small', '', now ? (now.gift ? 'Given by the host. ' : 'Monthly. ') + (now.renews ? 'Renews on ' : 'Ends on ') + day(now.end) + '.' : S.cloudCode ? 'The usage that comes with your access code. A plan adds more every month.' : 'Enter your access code to subscribe.')),
    billing?.manage && open ? btn('Manage plan', b => pay('/billing/portal', {}, b)) : null);
  p.append(head);
  if (now?.five) p.append(limitRow('5-hour limit', now.five), limitRow('Weekly limit', now.week));

  const grid = el('div', 'plans');
  for (const plan of billing?.plans || PLAN_CARDS) {
    const mine = now?.id === plan.id;
    const act = mine ? btn('Your current plan', () => {}, 'ghost wide')
      : !S.cloudCode ? btn('Enter access code', () => { $('overlay').hidden = true; cloudPanel(); }, 'ghost wide')
      : btn(paying ? 'Cancel ' + now.name + ' first' : 'Get ' + plan.name, b => pay('/billing/checkout', { plan: plan.id }, b), paying ? 'ghost wide' : 'primary wide');
    if (mine || paying || (S.cloudCode && !open)) act.disabled = true;
    const list = el('ul');
    list.append(el('li', '', `≈ ${replies(weekOf(plan.usageEur) / 5)} replies per 5 hours*`), el('li', '', `≈ ${replies(weekOf(plan.usageEur))} replies per week*`), el('li', '', `Up to €${plan.usageEur} usage a month`));
    const price = box('price', el('b', '', '€' + plan.eur), el('span', '', '/ month'));
    grid.append(box('plan' + (mine ? ' mine' : ''), el('h5', '', plan.name), price, list, act));
  }
  p.append(grid);
  const problem = billingError || (billing && !open ? 'Subscriptions are not switched on yet.' : '');
  if (problem) p.append(el('p', 'warn', problem));
  if (billingNote) p.append(el('p', 'warn', billingNote));
  p.append(el('p', 'mute', 'Each plan has a 5-hour and a weekly limit. A window starts with your first message in it; when it is full you wait for the reset, or any free credit on your code is used. Usage is counted at API prices, up to twice what you pay. You pay on Stripe\'s page, it renews monthly and you can cancel any time.'),
    el('p', 'mute', '* Estimates for Cherub answers of about 750 words. Long answers and Code mode use much more; Seraph and Halo use less.'));
}

// connectors: MCP servers, on the internet or running on this PC. Keys are typed here and kept by the app, never shown again
const net_ = (name, url, auth, about, colour, extra) => ({ id: url, name, url, auth, about, colour, kind: 'online', ...extra });
const pc = (preset, name, about, colour) => ({ id: 'local:' + preset, preset, name, about, colour, auth: 'local', kind: 'local' });
const google = (api, name, about, colour, scope) => net_(name, `https://${api}mcp.googleapis.com/mcp/v1`, 'google', about, colour, { scope: scope.split(' ').map(s => 'https://www.googleapis.com/auth/' + s).join(' ') });
const CATALOGUE = [
  pc('roblox', 'Roblox Studio', 'Build and test your game in Studio', '#335fff'),
  pc('files', 'Files', 'Read and write one folder you choose', '#b45309'),
  pc('blender', 'Blender', '3D scenes, with the Blender add-on', '#ea580c'),
  pc('playwright', 'Browser (Playwright)', 'Open and click through web pages', '#15803d'),
  pc('devtools', 'Chrome DevTools', 'Inspect and debug pages in Chrome', '#2563eb'),
  pc('memory', 'Memory', 'Remember facts between chats', '#7c3aed'),
  pc('thinking', 'Step by step thinking', 'A scratchpad for hard problems', '#475569'),
  net_('GitHub', 'https://api.githubcopilot.com/mcp/', 'token', 'Repositories, issues, pull requests', '#24292f', { hint: 'Make a personal access token on github.com: Settings, Developer settings' }),
  google('gmail', 'Gmail', 'Search, read and draft email', '#d93025', 'gmail.readonly gmail.compose'),
  google('drive', 'Google Drive', 'Find and read your files', '#188038', 'drive.readonly drive.file'),
  google('calendar', 'Google Calendar', 'Look up and plan events', '#1a73e8', 'calendar.events calendar.calendarlist.readonly'),
  google('docs', 'Google Docs', 'Read and write documents', '#1967d2', 'documents'),
  google('sheets', 'Google Sheets', 'Read and edit spreadsheets', '#0f9d58', 'spreadsheets'),
  net_('Notion', 'https://mcp.notion.com/mcp', 'oauth', 'Pages and databases', '#111827'),
  net_('Canva', 'https://mcp.canva.com/mcp', 'oauth', 'Designs', '#0891b2'),
  net_('Figma', 'https://mcp.figma.com/mcp', 'oauth', 'Design files', '#9333ea'),
  net_('Linear', 'https://mcp.linear.app/mcp', 'oauth', 'Issues and projects', '#5b5fc7'),
  net_('GitLab', 'https://gitlab.com/api/v4/mcp', 'oauth', 'Projects and merge requests', '#e24329'),
  net_('Atlassian', 'https://mcp.atlassian.com/v1/mcp', 'oauth', 'Jira and Confluence', '#0052cc'),
  net_('Todoist', 'https://ai.todoist.net/mcp', 'oauth', 'Your to-do lists', '#e44332'),
  net_('ClickUp', 'https://mcp.clickup.com/mcp', 'oauth', 'Tasks and docs', '#7b68ee'),
  net_('monday.com', 'https://mcp.monday.com/mcp', 'oauth', 'Boards and tasks', '#f0476a'),
  net_('Airtable', 'https://mcp.airtable.com/mcp', 'oauth', 'Bases and records', '#c2410c'),
  net_('Dropbox', 'https://mcp.dropbox.com/mcp', 'oauth', 'Your files', '#0061ff'),
  net_('Miro', 'https://mcp.miro.com', 'oauth', 'Whiteboards', '#a16207'),
  net_('Sentry', 'https://mcp.sentry.dev/mcp', 'oauth', 'Errors in your apps', '#6c5fc7'),
  net_('Vercel', 'https://mcp.vercel.com', 'oauth', 'Web deployments', '#18181b'),
  net_('Netlify', 'https://netlify-mcp.netlify.app/mcp', 'oauth', 'Web deployments', '#0e7490'),
  net_('Cloudflare', 'https://mcp.cloudflare.com/mcp', 'oauth', 'Your Cloudflare account', '#d97706'),
  net_('Supabase', 'https://mcp.supabase.com/mcp', 'oauth', 'Databases', '#059669'),
  net_('Neon', 'https://mcp.neon.tech/mcp', 'oauth', 'Postgres databases', '#0d9488'),
  net_('Prisma', 'https://mcp.prisma.io/mcp', 'oauth', 'Databases', '#334155'),
  net_('PayPal', 'https://mcp.paypal.com/mcp', 'oauth', 'Invoices and payments', '#003087'),
  net_('Square', 'https://mcp.squareup.com/mcp', 'oauth', 'Shop and payments', '#3f3f46'),
  net_('Intercom', 'https://mcp.intercom.com/mcp', 'oauth', 'Customer conversations', '#286efa'),
  net_('Fireflies', 'https://mcp.fireflies.ai/mcp', 'oauth', 'Meeting notes', '#be185d'),
  net_('Wix', 'https://mcp.wix.com/mcp', 'oauth', 'Wix sites', '#4f46e5'),
  net_('Webflow', 'https://mcp.webflow.com/mcp', 'oauth', 'Webflow sites', '#146ef5'),
  net_('Zapier', 'https://mcp.zapier.com/api/mcp/mcp', 'oauth', 'Actions in thousands of apps', '#ff4f00'),
  net_('Apify', 'https://mcp.apify.com', 'oauth', 'Web scrapers', '#16a34a'),
  net_('Hugging Face', 'https://huggingface.co/mcp', 'none', 'Search models and datasets', '#ca8a04'),
  net_('Microsoft Learn', 'https://learn.microsoft.com/api/mcp', 'none', 'Microsoft documentation', '#0067b8'),
  net_('Context7', 'https://mcp.context7.com/mcp', 'none', 'Current docs for code libraries', '#0f766e'),
  net_('DeepWiki', 'https://mcp.deepwiki.com/mcp', 'none', 'Ask about public GitHub projects', '#6d28d9'),
  net_('Cloudflare Docs', 'https://docs.mcp.cloudflare.com/mcp', 'none', 'Cloudflare documentation', '#b45309'),
];
// without Windows there is no program to run and no browser sign-in to come back from
const usable = x => canCode || x.auth === 'token' || x.auth === 'none';
const same = (c, x) => x.preset ? c.preset === x.preset : c.url === x.url;
let linked = null, linkNote = '', linkOpen = '', linkSearch = '', linkKind = 'all', linkBusy = '';
const toolCache = {}, linkProblems = {};
async function loadLinked() {
  const r = await connect('list');
  linked = Array.isArray(r) ? r : [];
  return linked;
}
// try it straight away, so a broken connector is seen here and not in the middle of a chat
async function tryLink(c) {
  linkBusy = c.id; redraw('connectors');
  try {
    delete toolCache[c.id]; delete linkProblems[c.id]; modes.forget(c.id);
    toolCache[c.id] = await modes.tools(a => connect('post', a), c);
    linkNote = '';
  } catch (e) { linkNote = c.name + ' did not connect. ' + e.message; }
  linkBusy = ''; redraw('connectors');
}
async function linkDo(action, args, wait) {
  linkNote = wait || '';
  if (wait) redraw('connectors');
  const r = await connect(action, args);
  linkNote = r?.error || '';
  if (args.id) { delete toolCache[args.id]; delete linkProblems[args.id]; modes.forget(args.id); }
  await loadLinked();
  redraw('connectors');
  return r;
}
async function addLink(action, args) {
  const r = await linkDo(action, args);
  if (!r || r.error || r.cancelled) return;
  linkOpen = '';
  if (args.auth === 'oauth') {
    const done = await linkDo('signin', { id: r.id }, 'Finish signing in in your browser...');
    if (done?.error) return;
  }
  await tryLink(linked.find(c => c.id === r.id) || r);
}
const input = (label, secret) => { const i = el('input', 'field'); i.placeholder = label; i.setAttribute('aria-label', label); i.autocomplete = 'off'; i.spellcheck = false; if (secret) i.type = 'password'; return i; };

function linkForm(x) {
  const form = el('form', 'linkform');
  const go = (label, fn) => { const b = el('button', 'primary small', label); b.type = 'submit'; form.onsubmit = e => { e.preventDefault(); fn(); }; return b; };
  const cancel = btn('Cancel', () => { linkOpen = ''; redraw('connectors'); }, 'ghost small');
  const note = text => el('small', '', text);
  if (x.auth === 'token') {
    const key = input('Paste your token', true);
    form.append(el('b', '', 'Connect ' + x.name), note(x.hint + '. It stays on this device and is only sent to ' + new URL(x.url).hostname + '.'), key,
      box('acts2', go('Connect', () => key.value.trim() && addLink('add', { name: x.name, url: x.url, token: key.value })), cancel));
  } else if (x.auth === 'google') {
    const id = input('Client ID'), secret = input('Client secret', true), steps = el('ol');
    ['Open console.cloud.google.com and make a project.', 'Turn on the ' + x.name + ' API and its MCP service.', 'Under Credentials, make an OAuth client of the type "Desktop app".', 'Paste its two values here.'].forEach(s => steps.append(el('li', '', s)));
    form.append(el('b', '', 'Connect ' + x.name), note('Google only lets your own app in. This is set up once:'), steps, id, secret,
      box('acts2', go('Sign in with Google', () => id.value.trim() && addLink('add', { name: x.name, url: x.url, scope: x.scope, auth: 'oauth', clientId: id.value, clientSecret: secret.value })), cancel));
  } else if (x.id === 'address') {
    const name = input('Name'), url = input('https://example.com/mcp'), key = input('Token, if it needs one', true);
    form.append(el('b', '', 'Server on the internet'), note('Only add servers you trust: what they return reaches the model.'), name, url, key,
      box('acts2', go('Connect', () => url.value.trim() && addLink('add', { name: name.value, url: url.value.trim(), token: key.value, auth: 'none' })), cancel));
  } else {
    const name = input('Name'), line = input('npx -y some-mcp-server');
    form.append(el('b', '', 'Program on this PC'), note('The command that starts the server. Windows asks you to confirm it before it is added.'), name, line,
      box('acts2', go('Add', () => line.value.trim() && addLink('addLocal', { name: name.value, line: line.value })), cancel));
  }
  return form;
}

function drawConnectors(list) {
  const words = linkSearch.trim().toLowerCase();
  const fits = (name, about, kind) => (linkKind === 'all' || linkKind === kind) && (!words || (name + ' ' + about).toLowerCase().includes(words));
  const mine = linked.filter(c => fits(c.name, c.where, c.local ? 'local' : 'online'));
  const rest = CATALOGUE.filter(x => usable(x) && !linked.some(c => same(c, x)) && fits(x.name, x.about, x.kind));
  list.replaceChildren();
  if (mine.length) {
    list.append(el('h4', '', 'Added'));
    for (const c of mine) {
      const known = CATALOGUE.find(x => same(c, x)), count = toolCache[c.id]?.length;
      if (canCode && c.local && c.on && linkProblems[c.id] === undefined) {
        linkProblems[c.id] = '';
        connect('check', { id: c.id }).then(r => { if (r?.problem) { linkProblems[c.id] = r.problem; redraw('connectors'); } });
      }
      const state = linkBusy === c.id ? 'Connecting...' : !c.signedIn ? 'Sign in needed' : !c.on ? 'Off' : linkProblems[c.id] ? linkProblems[c.id]
        : (c.local ? 'On this PC' : c.where) + (count ? ` · ${count} tool${count === 1 ? '' : 's'}` : '');
      const toggle = el('button', 'switch' + (c.on ? ' on' : ''));
      toggle.type = 'button'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', c.on); toggle.setAttribute('aria-label', 'Use ' + c.name);
      toggle.onclick = () => linkDo('toggle', { id: c.id, on: !c.on });
      list.append(entry(tile(c.name, known?.colour), c.name, el('small', c.signedIn && !(c.on && linkProblems[c.id]) ? '' : 'warn', state),
        !c.signedIn && canCode ? btn('Sign in', async () => { const r = await linkDo('signin', { id: c.id }, 'Finish signing in in your browser...'); if (!r?.error) tryLink({ ...c, signedIn: true }); }, 'ghost small') : null,
        c.signedIn && c.on && (!count || linkProblems[c.id]) && linkBusy !== c.id ? btn('Test', () => tryLink(c), 'ghost small') : null,
        twice('Remove', () => linkDo('remove', { id: c.id }), 'Remove ' + c.name), toggle));
    }
  }
  const custom = linkKind === 'local' ? ['command'] : linkKind === 'online' ? ['address'] : ['address', 'command'];
  for (const [kind, title] of [['local', 'On this PC'], ['online', 'Online services']]) {
    const group = rest.filter(x => x.kind === kind);
    if (!group.length) continue;
    list.append(el('h4', '', title));
    const grid = el('div', 'cards');
    for (const x of group) {
      if (linkOpen === x.id) { grid.append(linkForm(x)); continue; }
      const card = btn('', () => {
        if (x.auth === 'local') return addLink('addLocal', { preset: x.preset });
        if (x.auth === 'oauth' || x.auth === 'none') return addLink('add', { name: x.name, url: x.url, auth: x.auth });
        linkOpen = x.id; drawConnectors(list);
      }, 'card');
      card.setAttribute('aria-label', 'Add ' + x.name);
      card.append(tile(x.name, x.colour), box('who2', el('b', '', x.name), el('small', '', x.about)), el('span', 'plus', '+'));
      grid.append(card);
    }
    list.append(grid);
  }
  if (!mine.length && !rest.length) list.append(el('p', 'mute', 'Nothing matches. You can still add your own server below.'));
  list.append(el('h4', '', 'Your own server'));
  const own = el('div', 'cards');
  for (const id of custom.filter(k => canCode || k === 'address')) {
    if (linkOpen === id) { own.append(linkForm({ id, auth: 'custom' })); continue; }
    const card = btn('', () => { linkOpen = id; drawConnectors(list); }, 'card');
    card.append(tile('+', 'var(--hi)'), box('who2', el('b', '', id === 'address' ? 'By web address' : 'By command'), el('small', '', id === 'address' ? 'A remote MCP server' : 'A program on this PC')), el('span', 'plus', '+'));
    own.append(card);
  }
  list.append(own);
  if (!canCode) list.append(el('p', 'mute', 'Local connectors and the ones that sign in through a browser are in the Windows app.'));
}
function toolbar(placeholder, value, typed) {
  const find = input(placeholder);
  find.type = 'search'; find.value = value; find.oninput = () => typed(find.value);
  return box('toolbar', find);
}
function connectorsPane(p) {
  if (!linked) { loadLinked().then(() => redraw('connectors')); return void p.append(el('p', 'mute', 'Loading...')); }
  p.append(el('p', 'mute', 'Halo and Cherub can use these in Chat and Code, ' + (S.codePerm === 'all' ? 'without asking while the permission is AUTO.' : 'and ask you before every action.') + (cloud() ? ' In Cloud mode, results are sent to the cloud host.' : '')));
  const list = el('div');
  const bar = toolbar('Search connectors', linkSearch, v => { linkSearch = v; drawConnectors(list); });
  if (canCode) bar.append(seg([['all', 'All'], ['local', 'This PC'], ['online', 'Online']], linkKind, v => { linkKind = v; linkOpen = ''; renderSettings(); }));
  p.append(bar);
  if (linkNote) p.append(el('p', 'warn', linkNote));
  p.append(list);
  drawConnectors(list);
}

// the skills library comes from the AngelHosting host
let library = null, libraryNote = '', libraryAt = 0, skillSearch = '';
const words = name => name.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
function loadLibrary() {
  if (Date.now() - libraryAt < 5000) return;
  libraryAt = Date.now();
  connect('library').then(r => { library = Array.isArray(r) ? r : null; libraryNote = r?.error || ''; redraw('skills'); });
}
function drawSkills(list) {
  const change = async (action, name) => { const r = await connect(action, { name }); libraryNote = r?.error || ''; libraryAt = 0; await loadSkills(); redraw('skills'); };
  const q = skillSearch.trim().toLowerCase();
  const found = library.filter(s => !q || (words(s.name) + ' ' + s.description).toLowerCase().includes(q));
  list.replaceChildren();
  for (const [added, title] of [[true, 'Added'], [false, 'Library']]) {
    const group = found.filter(s => !!s.installed === added);
    if (!group.length) continue;
    list.append(el('h4', '', title));
    for (const s of group) list.append(entry(tile(s.name, added ? '#15803d' : '#475569'), words(s.name), el('small', '', s.description),
      added ? twice('Remove', () => change('uninstall', s.name), 'Remove ' + words(s.name)) : btn('Add', () => change('install', s.name), 'ghost small')));
  }
  if (!found.length) list.append(el('p', 'mute', library.length ? 'Nothing matches.' : 'The library is empty for now.'));
}
function skillsPane(p) {
  loadLibrary();
  p.append(el('p', 'mute', 'Step by step instructions the model reads before a kind of task. Add one, then just ask, or name it in your message.'));
  const list = el('div');
  const bar = toolbar('Search skills', skillSearch, v => { skillSearch = v; if (library) drawSkills(list); });
  if (canCode) bar.append(btn('My skills folder', () => window.seraph.code('openSkills'), 'ghost small'));
  p.append(bar);
  if (libraryNote) p.append(el('p', 'warn', libraryNote));
  p.append(list);
  if (library) drawSkills(list);
  else if (!libraryNote) list.append(el('p', 'mute', 'Loading...'));
  else loadSkills().then(() => {
    if (!userSkills.length || library) return;
    list.replaceChildren(el('h4', '', 'On this device'), ...userSkills.map(s => entry(tile(s.name, '#15803d'), words(s.name), el('small', '', s.description))));
  });
}

// what the connected services can do, asked for once and kept while the app is open
async function connectorTools(io) {
  const all = [];
  for (const c of (await loadLinked()).filter(x => x.on && x.signedIn)) {
    try {
      if (!toolCache[c.id]) { io.status('Connecting to ' + c.name, ''); toolCache[c.id] = await modes.tools(a => connect('post', a), c); }
      all.push(...toolCache[c.id].map(t => ({ ...t, connector: { id: c.id, name: c.name, where: c.where } })));
    } catch (e) { console.warn(c.name + ': ' + e.message); io.log?.({ k: 'step', title: 'Could not connect to ' + c.name, result: e.message, ok: false }); }
  }
  return all;
}

// ---- hook into the window ----
const drawLog = renderLog;
renderLog = function () { drawLog(); decorate(); };
async function setAuto(on) {
  if (canCode) return !!(await window.seraph.code('auto', { on }))?.on;
  return on && confirm('Turn on AUTO? The AI will use your connected services without asking. Something it reads could try to trick it.');
}
async function permit(v) {
  const was = S.codePerm;
  if (v === 'all' && !await setAuto(true)) return composer();
  if (v !== 'all' && was === 'all') await setAuto(false);
  S.codePerm = v; save(); composer();
  // a question already waiting is answered too
  if (v === 'all') pending?.(true);
}
const drawComposer = composer;
composer = function () {
  drawComposer();
  if (S.mode === 'host') return;
  const permission = $('left').children[1];
  // Chat only has connected services to ask about, so it has two choices
  const chatting = S.mode === 'chat', all = ['all', 'AUTO', 'Accepts everything without asking'];
  const choice = dropdown({ value: chatting && S.codePerm !== 'all' ? 'ask' : S.codePerm, icon: 'shield', label: 'Permission', onChange: permit,
    options: chatting ? [['ask', 'Ask first', 'Asks before using a connected service'], all]
      : [['read', 'Read only', 'Looks, never changes anything'], ['ask', 'Ask first', 'Shows each change before making it'], ['auto', 'Auto edits', 'Edits files at once; commands still ask'], all] });
  if (S.codePerm === 'all') choice.classList.add('danger');
  permission?.replaceWith(choice);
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
