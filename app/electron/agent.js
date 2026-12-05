// Account gate, permission and thinking levels, chat widgets and account actions.
// Actions are chosen by fixed rules, not by the model, so a bad reply can never act on a server.
let account = null;   // create-data of the signed-in user
S.perm = S.perm || 'ask'; S.think = S.think || 'fast';

const api = async (name, args) => {
  const r = await window.seraph.api(name, args);
  if (r.status === 401 || r.status === 419) { account = null; gate(); throw new Error('Your session ended. Connect again.'); }
  if (r.status < 200 || r.status >= 300 || r.data?.success === false)
    throw new Error(r.data?.message || r.error || `AngelHosting returned error ${r.status}.`);
  return r;
};
const money = n => `${Number(n).toLocaleString('en', { maximumFractionDigits: 2 })} ${account?.credits_display_name || 'credits'}`;
const gb = mb => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
const refreshAccount = async () => { account = (await api('account')).data; showAccount(); };

// ---- connect gate ----
function gate() {
  let g = $('gate');
  if (account && S.consent === 2) { g?.remove(); showAccount(); return; }
  if (!g) { g = el('div'); g.id = 'gate'; document.body.append(g); }
  const card = el('div', 'gatecard'), list = el('ul'), agree = el('input'), lab = el('label', 'agree'), btn = el('button', 'primary', account ? 'Allow' : 'Connect account'), msg = el('p', 'hint');
  ['See your servers, their status and your credit balance', 'Read server files, logs, activity, startup settings, backups and your tickets (Cherub)',
   'Start, restart or stop your servers, following your permission level', 'Send console commands, edit files, make backups and create servers, only after you press Confirm'].forEach(x => list.append(el('li', '', x)));
  agree.type = 'checkbox'; btn.disabled = true; agree.onchange = () => btn.disabled = !agree.checked;
  lab.append(agree, ' I allow the assistant to do this with my account');
  btn.onclick = async () => {
    btn.disabled = true; msg.textContent = 'Waiting for you to sign in…';
    try { if (account || await window.seraph.connect()) { S.consent = 2; save(); await refreshAccount(); listServers().catch(() => {}); gate(); return; } msg.textContent = 'Not connected.'; }
    catch (e) { msg.textContent = e.message; }
    btn.disabled = !agree.checked;
  };
  card.append(el('h2', '', 'Connect your AngelHosting account'), el('p', 'hint', 'You sign in on manage.angelhosting.xyz. The assistant never sees your password. It can then:'), list, lab, btn, msg);
  g.replaceChildren(card);
}
function showAccount() {
  const box = $('account'); if (!box || !account) return;
  const out = el('button', 'link', 'Disconnect');
  out.onclick = async () => { await window.seraph.disconnect(); account = null; known = []; S.chats = []; S.cur = null; save(); render(); gate(); };
  box.replaceChildren(el('b', '', money(account.user.credits)), el('span', '', `${account.user.servers_count} / ${account.user.server_limit} servers`), out);
}

// ---- widgets ----
function addWidget(c, m, type, data = {}) { Object.assign(m, { widget: type, data, key: 'reply' }); save(); renderLog(); toEnd(true); }
const say = (c, m, text) => { Object.assign(m, { reply: text, key: 'reply' }); delete m.widget; save(); renderLog(); toEnd(true); };
const button = (text, cls, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };
const line = (a, b) => { const r = el('div', 'wline'); r.append(el('span', '', a), el('b', '', b)); return r; };
const done = (x, text) => { x.data.done = text; save(); renderLog(); };

function renderWidget(c, x) {
  const w = el('div', 'widget'), d = x.data;
  if (d.done) { w.classList.add('closed'); w.append(el('div', '', d.done)); if (before.has(x)) w.append(button('Undo change', 'ghost', () => undo(x))); return w; }
  ({
    confirm() {
      w.append(el('h3', '', `${d.signal[0].toUpperCase() + d.signal.slice(1)} “${d.name}”?`), el('p', 'hint', d.signal === 'stop' ? 'Players will be disconnected.' : 'This acts on your real server.'));
      const row = el('div', 'wrow');
      row.append(button('Confirm ' + d.signal, 'primary', () => power(x)), button('Cancel', 'ghost', () => done(x, 'Cancelled.')));
      w.append(row);
    },
    approve() {
      w.append(el('h3', '', d.title));
      if (d.detail) w.append(el('pre', 'change', d.detail));
      const row = el('div', 'wrow');
      row.append(button('Confirm', 'primary', () => approve(x)), button('Cancel', 'ghost', () => done(x, 'Cancelled.')));
      w.append(row);
    },
    servers() {
      w.append(el('h3', '', 'Your servers'));
      if (!d.list.length) w.append(el('p', 'hint', 'You have no servers yet.'));
      d.list.forEach(s => {
        const r = el('div', 'server'), info = el('div'), acts = el('div', 'wrow');
        info.append(el('b', '', s.name), el('small', '', s.state));
        if (S.perm !== 'read') ['start', 'restart', 'stop'].forEach(sig => acts.append(button(sig, 'ghost', () => requestPower(c, s, sig))));
        r.append(info, acts); w.append(r);
      });
    },
    quiz() {
      w.append(el('h3', '', 'Which server do you need?'));
      const qs = [['use', 'What will it run?', ['Minecraft', 'Discord bot', 'Something else']], ['size', 'How many players or users?', ['1–10', '10–40', '40+']], ['mods', 'Mods or plugins?', ['None', 'Some plugins', 'Heavy modpack']]];
      d.answers = d.answers || {};
      qs.forEach(([k, q, opts]) => {
        const row = el('div', 'chips');
        opts.forEach((o, i) => row.append(button(o, d.answers[k] === i ? 'chip on' : 'chip', () => { d.answers[k] = i; save(); renderLog(); })));
        w.append(el('p', '', q), row);
      });
      const go = button('Get recommendation', 'primary', () => {
        const a = d.answers, gbs = a.use === 1 ? [0.5, 1, 2][a.size] : [4, 6, 8][a.size] + [0, 1, 4][a.mods];
        done(x, `Suggested: about ${gbs} GB of RAM.`);
        const m = { model: S.model }; c.msgs.push(m); openCreate(c, m, gbs * 1024);
      });
      go.disabled = Object.keys(d.answers).length < qs.length; w.append(go);
    },
    create() { createForm(w, x); },
    ask() {
      w.append(el('h3', '', d.question));
      const answer = o => { if (run || !o) return; done(x, `${d.question} → ${o}`); $('q').value = o; send(); };
      const row = el('div', 'chips'), other = el('div', 'wrow'), own = el('input', 'field grow');
      d.options.forEach(o => row.append(button(o, 'chip', () => answer(o))));
      own.placeholder = 'Or type your own answer'; own.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); answer(own.value.trim()); } };
      other.append(own, button('Send', 'ghost', () => answer(own.value.trim())));
      w.append(row, other);
    },
    form() {
      w.append(el('h3', '', d.title));
      d.answers = d.answers || {};
      const go = button('Send answers', 'primary', () => {
        if (run) return;
        const text = d.questions.map((q, i) => `${q.question} ${q.options[d.answers[i]]}`).join('\n');
        done(x, text); $('q').value = text; send();
      });
      d.questions.forEach((q, i) => {
        const row = el('div', 'chips');
        q.options.forEach((o, j) => row.append(button(o, d.answers[i] === j ? 'chip on' : 'chip', () => {
          d.answers[i] = j; save(); [...row.children].forEach((b, k) => b.classList.toggle('on', k === j));
          go.disabled = Object.keys(d.answers).length < d.questions.length;
        })));
        w.append(el('p', 'q', q.question), row);
      });
      go.disabled = Object.keys(d.answers).length < d.questions.length;
      w.append(go);
    },
  })[x.widget]?.();
  return w;
}

function createForm(w, x) {
  const d = x.data;
  w.append(el('h3', '', 'Create a server'));
  if (!account) { w.append(el('p', 'hint', 'Connect your account first.')); return; }
  const name = el('input', 'field'); name.placeholder = 'Server name'; name.value = d.name || '';
  const sel = (items, value, label, onChange) => dropdown({ cls: 'field', label, value: value || '', options: items.map(i => [i.id, i.name]), onChange });
  const egg = sel(account.eggs, d.egg, 'Software', v => { d.egg = v; load(); }), loc = sel(account.locations, d.location, 'Location', v => { d.location = v; load(); });
  const plans = el('div', 'plans'), summary = el('div'), err = el('p', 'hint');
  const go = button('Create server', 'primary', () => {});
  const update = () => {
    const p = d.plans?.find(p => String(p.id) === String(d.product)), credits = Number(account.user.credits);
    summary.replaceChildren(line('Your balance', money(credits)));
    if (p) summary.append(line('Selected', `${p.name}: ${gb(p.memory)} RAM, ${p.cpu}% CPU, ${gb(p.disk)} disk`),
      line('Price', `${money(p.price)}${p.billing_period ? ' ' + p.billing_period : ''}`), line('Balance after first charge', money(credits - p.price)));
    go.disabled = S.perm === 'read' || !p || !name.value.trim() || credits < p.price || d.busy;
    err.textContent = S.perm === 'read' ? 'Permission is Read only.' : p && credits < p.price ? 'Not enough credits.' : d.error || '';
  };
  const drawPlans = () => {
    plans.replaceChildren(...(d.plans || []).map(p => {
      const b = button('', 'plan' + (String(p.id) === String(d.product) ? ' on' : ''), () => { d.product = p.id; d.error = ''; save(); drawPlans(); update(); });
      b.disabled = !!p.doesNotFit;
      b.append(el('b', '', p.name), el('small', '', `${gb(p.memory)} · ${p.cpu}% CPU · ${gb(p.disk)}`), el('span', '', p.doesNotFit ? 'No capacity' : money(p.price)));
      return b;
    }));
  };
  const load = async () => {
    d.plans = null; d.product = null; drawPlans(); update();
    if (!d.egg || !d.location) return;
    plans.replaceChildren(el('p', 'hint', 'Loading plans…'));
    try {
      const data = (await api('products', { egg: d.egg, location: d.location })).data;
      d.plans = (Array.isArray(data) ? data : data.products || []).map(({ id, name, price, memory, cpu, disk, billing_period, doesNotFit }) => ({ id, name, price, memory, cpu, disk, billing_period, doesNotFit }))
        .sort((a, b) => a.memory - b.memory);
      if (d.want) d.product = d.plans.find(p => !p.doesNotFit && p.memory >= d.want)?.id;
      d.error = d.plans.length ? '' : 'No plans for this combination.';
    } catch (e) { d.error = e.message; }
    save(); drawPlans(); update();
  };
  name.oninput = () => { d.name = name.value; update(); };
  go.onclick = async () => {
    const p = d.plans.find(p => String(p.id) === String(d.product));
    d.busy = true; update(); go.textContent = 'Creating…';
    try {
      const r = await api('create', { name: name.value.trim(), egg: d.egg, location: d.location, product: d.product });
      d.busy = false;
      done(x, r.status === 202 ? `“${name.value.trim()}” is queued and will be created automatically.` : `Created “${name.value.trim()}” (${p.name}, ${money(p.price)}).`);
      refreshAccount();
    } catch (e) { d.busy = false; d.error = e.message + ' Check your server list before trying again.'; save(); renderLog(); }
  };
  const cancel = button('Cancel', 'ghost', () => done(x, 'Server creation cancelled.')), row = el('div', 'wrow');
  row.append(go, cancel);
  w.append(name, el('p', '', 'Software'), egg, el('p', '', 'Location'), loc, plans, summary, err, row);
  drawPlans(); update();
}

// ---- actions ----
// checking every server is done by fixed rules, so none is skipped, repeated or changed
const HEALTH = /\b(analy[sz]e|check|are|is|how|health|diagnose|review)\b.*\b(all|every|each|my)\b.*\bserv\w*.*\b(efficien\w*|health\w*|perform\w*|working|running (well|fine|ok\w*|properly)|fine|ok(ay)?|properly|doing|lag\w*|usage)\b|\b(analy[sz]e|health[- ]?check|diagnose|review)\b.*\b(all|every|my)\b.*\bserv(er)?s+\b/i;
const percent = (used, limitMb) => limitMb > 0 ? Math.round(100 * used / (limitMb * 1048576)) : null;
function judge(r) {
  const x = r.data?.resources || {}, limits = r.limits || {}, state = r.data?.current_state || 'unknown';
  if (r.success === false) return { bad: true, text: `could not be checked: ${r.message || 'unreachable'}` };
  if (state !== 'running') return { bad: true, text: `is **${state}**, so there is no usage to measure.` };
  const memory = percent(x.memory_bytes, limits.memory), disk = percent(x.disk_bytes, limits.disk);
  const cpu = Math.round(x.cpu_absolute || 0), cpuShare = limits.cpu > 0 ? 100 * cpu / limits.cpu : 0;
  const part = (label, value, share) => value === null ? null : `${label} ${value}%${share >= 90 ? ' ⚠' : ''}`;
  const figures = [part('memory', memory, memory), part('CPU', cpu, cpuShare), part('disk', disk, disk)].filter(Boolean).join(', ');
  const problems = [memory >= 90 && 'memory is nearly full', cpuShare >= 90 && 'CPU is at its limit', disk >= 85 && 'disk is nearly full'].filter(Boolean);
  return { bad: problems.length > 0, text: `is running: ${figures}. ${problems.length ? 'Attention: ' + problems.join(', ') + '.' : 'No problem in these figures.'}` };
}
async function healthCheck(c, m) {
  const plan = [{ text: 'List your servers', state: 'now' }];
  const show = () => { m.plan = plan; save(); renderLog(); toEnd(); };
  m.reply = 'Checking your servers. Nothing will be changed.'; m.key = 'reply'; show();
  const list = await listServers();
  plan[0].state = 'done';
  list.forEach(s => plan.push({ text: 'Check ' + s.name, state: '' }));
  plan.push({ text: 'Compare and report', state: '' });
  const results = [];
  for (let i = 0; i < list.length; i++) {
    plan[i + 1].state = 'now'; show();
    try { results.push({ s: list[i], ...judge((await window.seraph.api('resources', { server: list[i].id })).data || { success: false }) }); }
    catch (e) { results.push({ s: list[i], bad: true, text: 'could not be checked: ' + e.message }); }
    plan[i + 1].state = 'done';
  }
  plan.at(-1).state = 'done';
  const bad = results.filter(r => r.bad).length;
  m.plan = plan;
  say(c, m, !list.length ? 'You have no servers yet.' :
    `I checked ${list.length} server${list.length === 1 ? '' : 's'} and changed nothing. ${bad ? bad + ' need' + (bad === 1 ? 's' : '') + ' a look.' : 'None shows a problem right now.'}\n\n` +
    results.map(r => `- **${r.s.name}** ${r.text}`).join('\n') + '\n\nThese are the figures at this moment, not an average over time.');
}
async function listServers() {
  const data = (await api('servers')).data, list = data.servers || [];
  // names that differ only in capitals, or not at all, get a short id so each can be told apart
  const twins = list.map(s => String(s.name).trim().toLowerCase());
  list.forEach((s, i) => { if (twins.indexOf(twins[i]) !== twins.lastIndexOf(twins[i])) s.name = `${s.name} (${String(s.id).slice(0, 6)})`; });
  return known = await Promise.all(list.map(async s => {
    let state = s.suspended ? 'suspended' : 'unknown';
    try { const r = (await api('resources', { server: s.id })).data; state = r.data?.current_state || state; } catch {}
    return { id: s.id, name: s.name, state };
  }));
}
async function power(x) {
  const d = x.data;
  if (S.perm === 'read') return done(x, 'Not done: permission is Read only.');
  done(x, `Sending ${d.signal} to “${d.name}”…`);
  try { await api('power', { server: d.server, signal: d.signal }); done(x, `Sent ${d.signal} to “${d.name}”.`); }
  catch (e) { done(x, `Could not ${d.signal} “${d.name}”: ${e.message}`); }
}
function requestPower(c, server, signal, m) {
  if (!m) { m = { model: S.model }; c.msgs.push(m); }
  if (S.perm === 'read') return say(c, m, 'Your permission level is Read only, so I did not do that.');
  addWidget(c, m, 'confirm', { server: server.id, name: server.name, signal });
  if (S.perm === 'auto' && signal !== 'stop') power(m);
}
async function openCreate(c, m, want) { try { await refreshAccount(); addWidget(c, m, 'create', { want }); } catch (e) { say(c, m, e.message); } }

// what the models may know about the signed-in account
let known = [];
function accountSummary() {
  if (!account) return '';
  return `Credit balance: ${money(account.user.credits)}. Servers: ${account.user.servers_count} of ${account.user.server_limit} allowed.` +
    (known.length ? ' Server list: ' + known.map(s => `${s.name} (${s.state})`).join(', ') + '.' : '');
}

// what a widget looked like, so the model knows what it already showed
function widgetText(m) {
  const d = m.data || {};
  const what = { ask: () => `a question: "${d.question}" with options ${(d.options || []).join(', ')}`, form: () => `a form: ${(d.questions || []).map(q => q.question).join(' ')}`,
    servers: () => 'the list of servers', approve: () => 'a confirmation: ' + d.title, create: () => 'the server order form', confirm: () => `a confirmation to ${d.signal} ${d.name}`, quiz: () => 'the server size helper' }[m.widget];
  return `(I showed ${what ? what() : 'a widget'}.${d.done ? ' Result: ' + d.done : ''})`;
}
const options = list => (Array.isArray(list) ? list : []).slice(0, 6).map(o => String(typeof o === 'object' ? o.label || o.text || '' : o).slice(0, 80)).filter(Boolean);

// ---- agent: what Cherub may look up, and the changes it may ask for ----
async function findServer(name) {
  const list = await listServers(), want = String(name || '').toLowerCase().trim();
  const same = list.find(s => s.name === String(name || '').trim());
  if (same) return same;
  const exact = list.filter(s => s.name.toLowerCase() === want), hits = exact.length ? exact : list.filter(s => s.name.toLowerCase().includes(want));
  if (hits.length === 1) return hits[0];
  throw new Error(`Which server? The user has: ${list.map(s => s.name).join(', ') || 'none'}.`);
}
const folderPath = p => '/' + String(p || '').replace(/^\/+/, '');
async function fileText(server, path) {
  const text = String((await api('file', { server, path })).data.content ?? '');
  if (text.length > 4e6 || text.includes('\u0000')) throw new Error('That file is too large or is not a text file.');
  return text;
}
async function agentTool(name, a) {
  if (!account || S.consent !== 2) throw new Error('The account is not connected.');
  if (name === 'list_tickets') return JSON.stringify((await api('tickets')).data).slice(0, 5000);
  const s = await findServer(a.server), server = s.id;
  if (name === 'server_status') return JSON.stringify((await api('resources', { server })).data);
  if (name === 'list_files') return (await api('files', { server, folder: folderPath(a.folder) })).data.files
    .map(f => `${f.is_file === false ? '[folder] ' : ''}${f.name}${f.is_file === false ? '' : ` (${f.size} bytes)`}`).join('\n') || 'The folder is empty.';
  if (name === 'read_file') {
    const text = await fileText(server, folderPath(a.path)), find = String(a.find || '').toLowerCase();
    if (!find) return brain.excerpt(brain.redact(text), 6000) || 'The file is empty.';
    const lines = text.split('\n'), hits = lines.map((l, i) => l.toLowerCase().includes(find) ? `${i + 1}: ${l}` : '').filter(Boolean);
    return hits.slice(-40).join('\n') || 'No line contains that text.';
  }
  const call = { server_activity: 'activity', startup_settings: 'startup', list_backups: 'backups' }[name];
  if (call) return JSON.stringify((await api(call, { server })).data).slice(0, 6000);
  throw new Error('Unknown tool.');
}

// the text before an edit, kept only while the app is open, so it can be undone
const before = new Map();
async function propose(c, m, name, a) {
  if (S.perm === 'read') return say(c, m, 'Your permission level is Read only, so I did not do that.');
  const s = await findServer(a.server), base = { action: name, server: s.id, name: s.name };
  if (name === 'create_backup') return addWidget(c, m, 'approve', { ...base, title: `Make a backup of “${s.name}”?` });
  if (name === 'send_command') {
    const command = String(a.command || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    if (!command) return say(c, m, 'I did not have a command to send.');
    return addWidget(c, m, 'approve', { ...base, command, title: `Send this command to “${s.name}”?`, detail: command });
  }
  const path = folderPath(a.path), find = String(a.find ?? ''), replace = String(a.replace ?? '');
  const text = await fileText(s.id, path);
  if (!find || find.includes('[hidden]') || replace.includes('[hidden]') || text.split(find).length !== 2)
    return say(c, m, `I could not make that change safely: the text to replace was not found exactly once in ${path}. Nothing was changed.`);
  addWidget(c, m, 'approve', { ...base, path, find, replace, title: `Change ${path} on “${s.name}”?`, detail: find.split('\n').map(l => '- ' + l).join('\n') + '\n' + replace.split('\n').map(l => '+ ' + l).join('\n') });
}
async function approve(x) {
  const d = x.data, server = d.server;
  done(x, 'Working…');
  try {
    if (d.action === 'send_command') { await api('command', { server, command: d.command }); done(x, `Sent to “${d.name}”: ${d.command}`); }
    else if (d.action === 'create_backup') { await api('backup', { server }); done(x, `Started a backup of “${d.name}”.`); }
    else {
      const text = await fileText(server, d.path);
      if (text.split(d.find).length !== 2) throw new Error('The file changed in the meantime.');
      await api('write', { server, path: d.path, content: text.split(d.find).join(d.replace) });
      before.set(x, text);
      done(x, `Saved ${d.path} on “${d.name}”. Restart the server if the setting needs it.`);
    }
  } catch (e) { done(x, 'That did not work: ' + e.message); }
}
async function undo(x) {
  const text = before.get(x), d = x.data;
  try { await api('write', { server: d.server, path: d.path, content: text }); before.delete(x); done(x, `Put ${d.path} back as it was.`); }
  catch (e) { done(x, 'Could not undo: ' + e.message); }
}

// widgets requested by a model. Server actions asked for by a model always need a confirmation click.
function onTool(c, m, tool) {
  const a = tool.args || {}, run_ = fn => { Object.assign(m, { reply: 'Checking your account…', key: 'reply' }); renderLog(); fn().catch(e => say(c, m, e.message)); };
  if (['send_command', 'edit_file', 'create_backup'].includes(tool.name)) return run_(() => propose(c, m, tool.name, a));
  if (tool.name === 'ask_user' && a.question && options(a.options).length)
    return addWidget(c, m, 'ask', { question: String(a.question).slice(0, 300), options: options(a.options) });
  if (tool.name === 'questionnaire') {
    const questions = (Array.isArray(a.questions) ? a.questions : []).slice(0, 5).map(q => ({ question: String(q?.question || '').slice(0, 200), options: options(q?.options) })).filter(q => q.question && q.options.length);
    if (questions.length) return addWidget(c, m, 'form', { title: String(a.title || 'A few questions').slice(0, 120), questions });
  }
  if (tool.name === 'ask_user' && a.question) return say(c, m, String(a.question));
  if (!account && ['show_servers', 'create_server', 'show_balance', 'power_server'].includes(tool.name)) return say(c, m, 'Connect your AngelHosting account first.');
  if (tool.name === 'show_servers') return run_(async () => { const list = await listServers(); delete m.reply; addWidget(c, m, 'servers', { list }); });
  if (tool.name === 'create_server') return openCreate(c, m);
  if (tool.name === 'show_balance') return run_(async () => { await refreshAccount(); say(c, m, `You have ${money(account.user.credits)}.`); });
  if (tool.name === 'recommend_plan') return addWidget(c, m, 'quiz');
  if (tool.name === 'power_server') return run_(async () => {
    const signal = a.signal === 'reboot' ? 'restart' : a.signal;
    if (!['start', 'stop', 'restart'].includes(signal)) throw new Error('I could not tell which action you meant.');
    if (S.perm === 'read') return say(c, m, 'Your permission level is Read only, so I did not do that.');
    const list = await listServers(), want = String(a.server || '').toLowerCase();
    const hits = list.filter(s => s.name.toLowerCase().includes(want));
    if (hits.length === 1) return addWidget(c, m, 'confirm', { server: hits[0].id, name: hits[0].name, signal });
    delete m.reply; addWidget(c, m, 'servers', { list: hits.length ? hits : list });
  });
  say(c, m, 'I could not open that widget.');
}

// returns true when the message is an account action, handled here instead of by the model
function route(c, m, text) {
  const q = text.toLowerCase().trim();
  const asking = /^(how|why|what is|what does|explain)\b/.test(q);
  if (S.model === 'Cherub' && /\b(files?|logs?|config|console|backups?|plugins?|propert\w+|errors?|crash\w*|why|command|tickets?)\b/.test(q)) return false;
  const run = fn => { Object.assign(m, { reply: 'Checking your account…', key: 'reply' }); renderLog(); fn().catch(e => say(c, m, e.message)); return true; };
  if (HEALTH.test(q)) return run(() => healthCheck(c, m));
  const again = !asking && q.match(/\bturn (?:my |the )?(.+?) (?:server )?off and (?:back )?on\b/);
  const pm = again ? [q, 'restart', again[1]] : !asking && q.match(/^(?:please |can you |could you )?(start|stop|restart|reboot)\b\s*(.*)$/);
  if (pm) return run(async () => {
    const signal = pm[1] === 'reboot' ? 'restart' : pm[1], list = await listServers();
    const wanted = pm[2].replace(/\b(my|the|server|please)\b/g, '').replace(/[?.!"“”]/g, '').trim();
    const hits = wanted ? list.filter(s => s.name.toLowerCase().includes(wanted)) : list;
    if (hits.length === 1) return requestPower(c, hits[0], signal, m);
    delete m.reply; addWidget(c, m, 'servers', { list: hits.length ? hits : list });
  });
  if (!asking && /\b(create|make|deploy|order|buy|set ?up)\b.*\bserver\b|\bnew server\b/.test(q)) { openCreate(c, m); return true; }
  if (/\b(which|what) (server|plan) (do i|should i)|help me (choose|pick)|questionn?aire|quiz/.test(q)) { addWidget(c, m, 'quiz'); return true; }
  if (/\b(list|show|check)\b.*\bservers?\b|\bmy servers?\b.*\b(status|online|running)\b|^(my )?servers\??$|status of my/.test(q))
    return run(async () => { const list = await listServers(); delete m.reply; addWidget(c, m, 'servers', { list }); });
  if (!asking && /^(what('s| is) |show |check )?(me )?(my )?(balance|credits)\W*$|\bmy (balance|credits)\b|\bcredits do i have\b/.test(q)) return run(async () => { await refreshAccount(); say(c, m, `You have ${money(account.user.credits)} and ${account.user.servers_count} of ${account.user.server_limit} servers.`); });
  return false;
}

// buttons that can be pressed again after a restart would be stale
S.chats.forEach(c => c.msgs.forEach(x => {
  if (x.widget && !x.data.done && x.widget !== 'quiz') x.data = { ...x.data, done: 'This request expired. Ask again.' };
}));

composer();
(async () => { try { const r = await window.seraph.api('account'); if (r.status === 200) { account = r.data; listServers().catch(() => {}); } } catch {} gate(); renderLog(); })();
