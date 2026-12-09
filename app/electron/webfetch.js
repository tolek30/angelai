// Reads one web page as plain text for the AI. Only http and https, and never this computer or the home network:
// every address is checked first, also after each redirect.
const dns = require('dns').promises;
const net = require('net');

const privateIp = ip => {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    return x === '::1' || x === '::' || x.startsWith('::ffff:') || /^f[cd]/.test(x) || /^fe[89ab]/.test(x);
  }
  return true;
};

async function publicHost(host) {
  const h = host.replace(/^\[|\]$/g, '');
  if (/(^|\.)(localhost|local|internal|lan|home|corp)$/i.test(h) || !h.includes('.') && !net.isIP(h)) return false;
  if (net.isIP(h)) return !privateIp(h);
  const list = await dns.lookup(h, { all: true });
  return list.length > 0 && list.every(a => !privateIp(a.address));
}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '-', mdash: '-', hellip: '...', copy: '(c)' };
const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, parseInt(e.slice(e[1].toLowerCase() === 'x' ? 2 : 1), e[1].toLowerCase() === 'x' ? 16 : 10)) || 32) : ENTITIES[e.toLowerCase()] ?? m);
function plain(body, type) {
  if (!/html/i.test(type) && !/^\s*<(!doctype|html)/i.test(body)) return body.trim();
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, ' ').trim() || '');
  const text = decode(body
    .replace(/<(script|style|noscript|svg|head|template)[\s>][\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => (/^https?:/i.test(href) ? `${label} (${href})` : label) + ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|pre|table|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return (title ? `Title: ${title}\n\n` : '') + text;
}

async function limited(r, max) {
  const reader = r.body?.getReader?.();
  if (!reader) return (await r.text()).slice(0, max);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.length;
    if (size >= max) { await reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, max);
}

// fetcher and check can be swapped in tests
async function read(raw, fetcher = fetch, check = publicHost) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { return { error: 'That is not a web address. Give the whole address, starting with https://' }; }
  for (let hop = 0; hop < 5; hop++) {
    if (!/^https?:$/.test(url.protocol)) return { error: 'Only http and https addresses can be read.' };
    if (url.username || url.password) return { error: 'Addresses with a login in them are not read.' };
    if (!await Promise.resolve().then(() => check(url.hostname)).catch(() => false)) return { error: 'That address is not a public website, so it is not read.' };
    let r;
    try {
      r = await fetcher(url.href, { redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' } });
    } catch (e) { return { error: 'Could not reach that page: ' + String(e.message || e).slice(0, 100) }; }
    const to = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && to) { try { url = new URL(to, url); } catch { return { error: 'The page sent you to a broken address.' }; } continue; }
    if (r.type === 'opaqueredirect') return { error: 'The page redirects somewhere this app cannot follow. Try the address it redirects to.' };
    if (!r.ok) return { error: `The page answered ${r.status}.` };
    const type = r.headers.get('content-type') || '';
    if (type && !/text\/|json|xml|javascript/i.test(type)) return { error: `That is not a text page (${type.split(';')[0]}).` };
    return { url: url.href, text: plain(await limited(r, 1500000), type).slice(0, 200000) || '(the page has no text)' };
  }
  return { error: 'The page redirects too many times.' };
}

// Electron's own fetch refuses to show a redirect, so pages are asked for with net.request, which reports each one
function viaElectron(net) {
  const lower = h => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const getter = h => name => { const v = h[name.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null; };
  return (href, { headers = {}, signal } = {}) => new Promise((resolve, reject) => {
    const req = net.request({ url: href, method: 'GET', redirect: 'manual', useSessionCookies: false });
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    const stop = () => { try { req.abort(); } catch {} reject(new Error('it took too long')); };
    signal?.addEventListener('abort', stop, { once: true });
    req.on('redirect', (status, _method, url, h) => { resolve({ status, ok: false, headers: { get: getter({ ...lower(h), location: url }) } }); try { req.abort(); } catch {} });
    req.on('response', res => {
      const h = lower(res.headers), chunks = [];
      let size = 0;
      const body = new Promise(done => {
        res.on('data', c => { chunks.push(c); size += c.length; if (size >= 1500000) { done(); try { req.abort(); } catch {} } });
        res.on('end', done); res.on('error', done); res.on('aborted', done);
      }).then(() => Buffer.concat(chunks).toString('utf8').slice(0, 1500000));
      resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, headers: { get: getter(h) }, text: () => body });
    });
    req.on('error', reject);
    req.end();
  });
}

module.exports = { read, plain, publicHost, privateIp, viaElectron };
