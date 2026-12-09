// Markdown rendering, composer controls, model download and model settings.
// Model text is only ever inserted as text nodes, never as HTML.

// only https links are made clickable; where the words differ from the address, the site is shown beside them
function link(url, words) {
  let host;
  try { const u = new URL(url); if (u.protocol !== 'https:') throw 0; host = u.hostname.replace(/^www\./, ''); } catch { return document.createTextNode(words && words !== url ? `${words} (${url})` : url); }
  const out = document.createDocumentFragment(), a = el('a', '', words || url);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = url;
  out.append(a);
  if (words && words !== url && !words.toLowerCase().includes(host.toLowerCase())) out.append(el('span', 'linkhost', ` (${host})`));
  return out;
}
function inline(text) {
  const out = document.createDocumentFragment();
  const re = /(`[^`\n]+`)|\*\*([^\n]+?)\*\*|\*([^*\s][^*\n]*?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https:\/\/[^\s<>"'`\]]*[^\s<>"'`\]).,;:!?*])/g;
  let at = 0, m;
  while ((m = re.exec(text))) {
    out.append(text.slice(at, m.index));
    if (m[1]) { const inner = m[1].slice(1, -1); out.append(/^https:\/\/\S+$/.test(inner) ? link(inner) : el('code', '', inner)); }
    else if (m[2]) { const b = el('strong'); b.append(inline(m[2])); out.append(b); }
    else if (m[3]) { const i = el('em'); i.append(inline(m[3])); out.append(i); }
    else if (m[4]) out.append(link(m[5], m[4]));
    else out.append(link(m[6]));
    at = re.lastIndex;
  }
  out.append(text.slice(at));
  return out;
}

function codeBlock(lang, code) {
  const box = el('div', 'code'), head = el('div', 'codehead'), copy = el('button', '', 'Copy code'), pre = el('pre');
  copy.type = 'button';
  copy.onclick = () => navigator.clipboard.writeText(code).then(() => { copy.textContent = 'Copied'; setTimeout(() => copy.textContent = 'Copy code', 1500); }, () => {});
  head.append(el('span', '', lang || 'text'), copy);
  pre.append(el('code', '', code));
  box.append(head, pre);
  return box;
}

function md(source) {
  const out = document.createDocumentFragment(), lines = String(source).replace(/\r/g, '').split('\n');
  const item = /^\s*([-*•]|\d+[.)])\s+(.*)$/;
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const special = (l, next) => /^\s*```/.test(l) || /^#{1,4}\s/.test(l) || item.test(l) || /^\s*>/.test(l) || /^\s*---+\s*$/.test(l) || (l.includes('|') && /^[\s|:-]+-[\s|:-]*$/.test(next || ''));
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if ((m = l.match(/^\s*```\s*([\w+#.-]*)/))) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.append(codeBlock(m[1], code.join('\n'))); i++;
    } else if (!l.trim()) i++;
    else if ((m = l.match(/^(#{1,4})\s+(.*)$/))) { const h = el('h' + (m[1].length + 2)); h.append(inline(m[2])); out.append(h); i++; }
    else if (/^\s*---+\s*$/.test(l)) { out.append(el('hr')); i++; }
    else if (l.includes('|') && /^[\s|:-]+-[\s|:-]*$/.test(lines[i + 1] || '')) {
      const table = el('table'), row = (line, tag) => { const tr = el('tr'); cells(line).forEach(c => { const td = el(tag); td.append(inline(c)); tr.append(td); }); table.append(tr); };
      row(l, 'th');
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) row(lines[i], 'td');
      const wrap = el('div', 'table'); wrap.append(table); out.append(wrap);
    } else if ((m = l.match(item))) {
      const ordered = /\d/.test(m[1]), list = el(ordered ? 'ol' : 'ul');
      if (ordered) list.start = parseInt(m[1], 10);
      while (i < lines.length) {
        const x = lines[i].match(item);
        if (x && /\d/.test(x[1]) === ordered) { const li = el('li'); li.append(inline(x[2])); list.append(li); i++; }
        else if (/^\s{2,}\S/.test(lines[i]) && list.lastChild && !/^\s*```/.test(lines[i])) { list.lastChild.append(el('br'), inline(lines[i].trim())); i++; }
        else break;
      }
      out.append(list);
    } else if (/^\s*>/.test(l)) {
      const q = el('blockquote');
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.append(inline(lines[i].replace(/^\s*>\s?/, '')), el('br'));
      out.append(q);
    } else {
      const p = el('p'); p.append(inline(l));
      for (i++; i < lines.length && lines[i].trim() && !special(lines[i], lines[i + 1]); i++) p.append(el('br'), inline(lines[i]));
      out.append(p);
    }
  }
  return out;
}

// ---- icons ----
const ICON = {
  send: 'M12 19V5M5 12l7-7 7 7', stop: 'M7 7h10v10H7z', plus: 'M12 5v14M5 12h14',
  web: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M2 12h20M12 2c3 3 3 17 0 20-3-3-3-17 0-20',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  chevron: 'M6 9l6 6 6-6', next: 'M9 6l6 6-6 6', sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6', down: 'M12 3v12M7 10l5 5 5-5M5 21h14',
};

// ---- dropdown menus (used instead of the system's own) ----
let openMenu = null;
function closeMenu() { if (!openMenu) return; openMenu.sub?.remove(); openMenu.menu.remove(); openMenu.button.setAttribute('aria-expanded', 'false'); openMenu = null; }
// places a popup next to its button, inside the window
function place(menu, button) {
  const b = button.getBoundingClientRect();
  if (button.classList.contains('field')) menu.style.minWidth = menu.style.maxWidth = button.offsetWidth + 'px';
  document.body.append(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight, below = innerHeight - b.bottom;
  const up = below < h + 12 && b.top > below;
  menu.style.left = Math.max(8, Math.min(b.left, innerWidth - w - 8)) + 'px';
  menu.style.top = up ? Math.max(8, b.top - h - 6) + 'px' : b.bottom + 6 + 'px';
  menu.style.transformOrigin = up ? 'bottom' : 'top';
}
function popup(button, build) {
  button.setAttribute('aria-haspopup', 'listbox'); button.setAttribute('aria-expanded', 'false');
  button.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    const same = openMenu?.button === button;
    closeMenu(); if (same) return;
    $('modelpanel')?.remove();
    const menu = el('div', 'menu'); menu.setAttribute('role', 'listbox'); menu.onclick = x => x.stopPropagation();
    build(menu); openMenu = { menu, button }; button.setAttribute('aria-expanded', 'true');
    place(menu, button);
    (menu.querySelector('.opt.on') || menu.querySelector('.opt:not(:disabled)'))?.focus();
  };
}
function option(label, hint, on, pick) {
  const o = el('button', 'opt' + (on ? ' on' : '')), text = el('span');
  o.type = 'button'; o.setAttribute('role', 'option'); o.setAttribute('aria-selected', on);
  text.append(el('b', '', label)); if (hint) text.append(el('small', '', hint));
  o.append(text, el('i', 'tick'));
  o.onclick = () => { closeMenu(); pick(); };
  return o;
}
// options: [value, label, hint]
function dropdown({ options, value, onChange, icon, cls = 'pill', placeholder = 'Choose', label }) {
  const b = el('button', 'dd ' + cls); b.type = 'button'; if (label) b.setAttribute('aria-label', label);
  const draw = () => {
    const found = options.find(o => String(o[0]) === String(b.value));
    b.innerHTML = icon ? svg(icon) : '';
    b.append(el('span', found ? '' : 'empty', found ? found[1] : placeholder));
    b.insertAdjacentHTML('beforeend', svg('chevron'));
  };
  b.value = value ?? ''; draw();
  popup(b, menu => options.forEach(([v, t, hint]) => menu.append(option(t, hint, String(v) === String(b.value), () => { b.value = v; draw(); b.focus(); onChange?.(v); }))));
  return b;
}
document.addEventListener('click', closeMenu);
addEventListener('resize', closeMenu);
document.addEventListener('scroll', e => { if (openMenu && !openMenu.menu.contains(e.target) && !openMenu.sub?.contains(e.target) && e.target.id !== 'log') closeMenu(); }, true);
document.addEventListener('keydown', e => {
  if (!openMenu) return;
  if (e.key === 'Escape' || e.key === 'Tab') { const b = openMenu.button; closeMenu(); if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); b.focus(); } return; }
  // number keys pick a model while its menu is open
  const numbered = /^[1-9]$/.test(e.key) && openMenu.menu.querySelector(`[data-key="${e.key}"]`);
  if (numbered) { e.preventDefault(); numbered.click(); return; }
  const inSub = openMenu.sub?.contains(document.activeElement);
  if (e.key === 'ArrowRight' && document.activeElement?.classList.contains('more')) { e.preventDefault(); document.activeElement.click(); openMenu.sub?.querySelector('.opt:not(:disabled)')?.focus(); return; }
  if (e.key === 'ArrowLeft' && inSub) { e.preventDefault(); const row = openMenu.row; openMenu.sub.remove(); openMenu.sub = null; row.focus(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const all = [...(inSub ? openMenu.sub : openMenu.menu).querySelectorAll('.opt:not(:disabled)')], at = all.indexOf(document.activeElement);
  all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
}, true);

// ---- model and version picker, next to the send button ----
const THINKING = [['fast', 'Fast', 'Answers straight away'], ['think', 'Think', 'Reasons before answering'], ['deep', 'Deep', 'Longer reasoning and replies'], ['xhigh', 'XHigh', 'Reasons harder and checks as it goes'], ['max', 'Max', 'Also reviews its answer and fixes it']];
const versionsOf = name => { const found = (st.models || []).filter(id => id.startsWith(name.toLowerCase() + '-')).map(id => id.slice(name.length + 1)).sort(); return found.length ? found : ['0.5']; };
// Seraph 0.5 cannot reason or see pictures; 0.6 can
const oldSeraph = () => S.model === 'Seraph' && !(parseFloat(version('Seraph')) >= 0.6);
const thinkingName = () => THINKING.find(t => t[0] === S.think)?.[1] || 'Fast';
function choose(name, v) {
  S.versions = S.versions || {}; S.versions[name] = v; failed = '';
  set('model', name);
}
// what is still to be downloaded, or nothing when the model is on this device
function missing(id) {
  if (!st.installed || st.installed.includes(id)) return '';
  const need = st.left?.[id] ?? st.sizes[id];
  return need ? (need >= 1e9 ? (need / 1e9).toFixed(1) + ' GB' : Math.ceil(need / 1e6) + ' MB') : '';
}
// one line under each model in the menu
const ABOUT = {
  'cherub-0.6': 'Smartest. Server problems and code',
  'cherub-0.5': 'Same quality as 0.6, but slower',
  'halo-0.6': 'Balanced. Everyday questions and code',
  'halo-0.5': 'Smaller, older Halo. Lighter to run',
  'seraph-0.6': 'Fastest. Quick everyday questions',
  'seraph-0.5': 'Older Seraph. No pictures or Thinking',
  forge: 'The next, bigger model',
};
function menuRow(label, { badge, right, on, key, more, off, pick, hint } = {}) {
  const o = el('button', 'opt line' + (on ? ' on' : '') + (more ? ' more' : ''));
  o.type = 'button'; o.setAttribute('role', 'option'); o.disabled = !!off;
  const name = el('span', 'name', label); if (badge) name.append(el('em', 'badge', badge));
  if (hint) {
    o.classList.add('described');
    const text = el('span', 'text');
    text.append(name, el('small', '', hint));
    o.append(text);
  } else o.append(name);
  if (right) o.append(el('span', 'right', right));
  if (on) o.append(el('i', 'tick'));
  else if (key) o.append(el('span', 'num', key));
  if (key) o.dataset.key = key;
  if (more) o.insertAdjacentHTML('beforeend', svg('next'));
  if (pick) o.onclick = () => { closeMenu(); pick(); };
  return o;
}
// a second menu beside the first one
function submenu(o, build) {
  const open = () => {
    if (!openMenu || (openMenu.sub && openMenu.row === o)) return;
    openMenu.sub?.remove();
    const sub = el('div', 'menu compact'); sub.setAttribute('role', 'listbox'); sub.onclick = e => e.stopPropagation();
    build(sub); document.body.append(sub); openMenu.sub = sub; openMenu.row = o;
    const m = openMenu.menu.getBoundingClientRect(), r = o.getBoundingClientRect(), w = sub.offsetWidth, h = sub.offsetHeight;
    // beside the menu where it fits, otherwise on top of it (narrow screens)
    const left = m.right + 6 + w <= innerWidth - 8 ? m.right + 6 : m.left - 6 - w >= 8 ? m.left - 6 - w : Math.max(8, m.right - w);
    sub.style.left = left + 'px';
    sub.style.top = Math.max(8, Math.min(r.top - 6, innerHeight - h - 8)) + 'px';
  };
  o.onclick = e => { e.stopPropagation(); open(); };
  o.onmouseenter = () => { if (matchMedia('(hover: hover)').matches) open(); };
}
function modelPicker() {
  const box = $('models'); if (!box) return;
  const b = el('button', 'modelbtn'); b.type = 'button'; b.setAttribute('aria-label', 'Model');
  b.append(el('b', '', title()));
  const label = () => thinkingName() + (S.ultra && S.mode !== 'host' ? ' · Ultracode' : '');
  if (!oldSeraph()) b.append(el('span', 'effort', label()));
  popup(b, menu => {
    menu.classList.add('compact', 'models');
    // Cherub is only listed where the device offers it (not on phones)
    const hasCherub = cloud() || (st.models || []).some(id => id.startsWith('cherub-'));
    // in cloud mode the list is what the host offers
    // every model is listed; the ones no machine can serve right now are greyed out
    const everyModel = [...new Set(['cherub-0.6', 'cherub-0.5', 'halo-0.6', 'halo-0.5', 'seraph-0.6', 'seraph-0.5', ...cloudModels])];
    const offered = name => everyModel.filter(id => id.startsWith(name.toLowerCase() + '-')).map(id => [name, id.slice(name.length + 1)]).sort().reverse();
    const idle = (name, v) => cloud() && !cloudModels.includes(name.toLowerCase() + '-' + v);
    const list = cloud() ? ['Cherub', 'Halo', 'Seraph'].flatMap(offered) : [...(hasCherub ? ['Cherub'] : []), 'Halo', 'Seraph'].flatMap(name => versionsOf(name).reverse().map(v => [name, v]));
    // only the newest of each is listed here; older ones are under More models
    const newest = {};
    for (const [name, v] of list) if (!newest[name] || parseFloat(v) > parseFloat(newest[name])) newest[name] = v;
    const older = list.filter(([name, v]) => v !== newest[name]);
    const modelRow = ([name, v], key) => {
      const none = idle(name, v), on = S.model === name && version(name) === v;
      // a greyed row cannot be picked, unless it is the one already in use
      const row = menuRow(name + ' ' + v, { key: none ? '' : key, hint: none ? 'No available machines' : ABOUT[name.toLowerCase() + '-' + v], badge: cloud() ? (none ? '' : 'Cloud') : missing(name.toLowerCase() + '-' + v), on, off: none && !on, pick: () => choose(name, v) });
      if (none) { row.classList.add('idle'); row.title = 'No machine is online that can run this model right now'; }
      return row;
    };
    list.filter(([name, v]) => v === newest[name]).forEach((m, i) => menu.append(modelRow(m, String(i + 1))));
    // moving back onto a model row closes the side menu
    menu.querySelectorAll('.opt').forEach(o => o.onmouseenter = () => { openMenu?.sub?.remove(); if (openMenu) openMenu.sub = null; });
    menu.append(el('hr'));
    const thinking = menuRow('Thinking', { more: true, off: oldSeraph(), right: !oldSeraph() ? thinkingName() : 'Not on Seraph 0.5' });
    submenu(thinking, sub => THINKING.forEach(([v, t, hint]) => sub.append(option(t, hint, S.think === v, () => { S.think = v; save(); modelPicker(); }))));
    // only Chat and Code can hand parts of a job to a team
    const why = S.model === 'Seraph' ? 'Not on Seraph' : S.mode === 'host' ? 'Chat and Code' : '';
    const ultra = menuRow('Ultracode', { right: why, off: !!why });
    ultra.setAttribute('role', 'switch'); ultra.setAttribute('aria-checked', !why && !!S.ultra); ultra.title = 'Splits a job between several AIs. Slower, and uses more tokens.';
    if (!why) {
      const knob = el('span', 'switch' + (S.ultra ? ' on' : ''));
      ultra.append(knob);
      ultra.onclick = e => {
        e.stopPropagation();
        S.ultra = !S.ultra; save();
        knob.classList.toggle('on', S.ultra); ultra.setAttribute('aria-checked', S.ultra);
        const effort = b.querySelector('.effort'); if (effort) effort.textContent = label();
      };
    }
    ultra.onmouseenter = () => { openMenu?.sub?.remove(); if (openMenu) openMenu.sub = null; };
    menu.append(thinking, ultra, el('hr'));
    // says which one is in use when it is an older one
    const inUse = older.find(([name, v]) => S.model === name && version(name) === v);
    const more = menuRow('More models', { more: true, right: inUse ? inUse.join(' ') : '' });
    submenu(more, sub => {
      sub.classList.add('models');
      older.forEach(m => sub.append(modelRow(m)));
      if (older.length) sub.append(el('hr'));
      (hasCherub ? ['Forge'] : ['Cherub', 'Forge']).forEach(name => sub.append(menuRow(name, { hint: name === 'Forge' ? ABOUT.forge : 'Server problems and code', right: name === 'Cherub' ? 'PC only' : 'Coming soon', off: true })));
    });
    const manage = menuRow('Delete downloaded models', { pick: openModels });
    manage.onmouseenter = () => { openMenu?.sub?.remove(); if (openMenu) openMenu.sub = null; };
    menu.append(more, manage);
  });
  box.replaceChildren(b);
}

// ---- tooltips ----
let tipBox = null;
function hideTip() { tipBox?.remove(); tipBox = null; }
document.addEventListener('mouseover', e => {
  const x = e.target.closest?.('[title],[data-tip]');
  hideTip(); if (!x || matchMedia('(hover: none)').matches) return;
  if (x.title) { x.dataset.tip = x.title; x.removeAttribute('title'); }
  if (!x.dataset.tip) return;
  tipBox = el('div', 'tip', x.dataset.tip); document.body.append(tipBox);
  const r = x.getBoundingClientRect(), w = tipBox.offsetWidth, h = tipBox.offsetHeight;
  tipBox.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  tipBox.style.top = (r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8) + 'px';
});
document.addEventListener('mousedown', hideTip, true);

// ---- composer: web and permission on the left, thinking and send on the right ----
const svg = name => `<svg viewBox="0 0 24 24"><path d="${ICON[name]}"/></svg>`;

function composer() {
  S.web = S.web !== false; S.perm = S.perm || 'ask'; S.think = S.think || 'fast';
  // it used to be one of the thinking levels
  if (S.think === 'ultra') { S.think = 'max'; S.ultra = true; save(); }
  closeMenu();
  $('attach').innerHTML = svg('plus');
  const web = el('button', 'pill' + (S.web ? ' on' : ''));
  web.type = 'button'; web.innerHTML = svg('web'); web.append('Search'); web.setAttribute('aria-pressed', S.web);
  web.title = 'Web search. Questions it looks up are sent to DuckDuckGo.';
  web.onclick = () => { S.web = !S.web; save(); web.classList.toggle('on', S.web); web.setAttribute('aria-pressed', S.web); };
  const pick = (key, icon, label, options) => dropdown({ options, value: S[key], icon, label, onChange: v => { S[key] = v; save(); } });
  $('left').replaceChildren(web, pick('perm', 'shield', 'Permission', [['read', 'Read only', 'Looks, never changes anything'], ['ask', 'Ask first', 'Confirms every action'], ['auto', 'Auto', 'Starts and restarts you type run at once']]));
  const models = el('div'); models.id = 'models';
  $('right').replaceChildren(models);
  modelPicker();
}

// ---- model download ----
async function downloadModel() {
  const model = mid();
  if (!await window.seraph.download(model)) return;
  do { await sleep(1000); await refresh(); showStatus(); } while (st.download?.state === 'running');
  modelPicker();
}

// ---- model settings (top right) ----
const MODEL_DEFAULTS = { temperature: 0, length: 1500, instructions: '' };
const modelSettings = () => { S.models = S.models || {}; return S.models[S.model] = { ...MODEL_DEFAULTS, ...S.models[S.model] }; };

function toggleModelPanel(force) {
  let p = $('modelpanel');
  if (p) { p.remove(); if (!force) return; }
  const m = modelSettings();
  p = el('div'); p.id = 'modelpanel'; p.onclick = e => e.stopPropagation();
  const slider = (label, key, min, max, step, show) => {
    const row = el('label', 'mrow'), value = el('b', '', show(m[key])), r = el('input'), head = el('span');
    r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = m[key];
    r.oninput = () => { m[key] = Number(r.value); value.textContent = show(m[key]); save(); };
    head.append(label, value); row.append(head, r); return row;
  };
  const text = el('textarea', 'field'); text.value = m.instructions; text.placeholder = 'For example: answer briefly, in Dutch.';
  text.oninput = () => { m.instructions = text.value; save(); };
  const reset = el('button', 'ghost', 'Reset'); reset.type = 'button';
  reset.onclick = () => { delete S.models[S.model]; save(); toggleModelPanel(true); };
  p.append(el('h4', '', `${S.model} settings`),
    slider('Creativity', 'temperature', 0, 1, 0.1, v => v === 0 ? 'Precise' : v.toFixed(1)),
    slider('Max reply length', 'length', 200, 4000, 100, v => `${v} tokens`),
    el('label', '', 'Custom instructions'), text, reset);
  document.body.append(p);
}
document.addEventListener('click', () => $('modelpanel')?.remove());
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('modelpanel')?.remove(); });
