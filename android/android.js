// The same window.seraph the Windows app has, backed by the Java side.
(() => {
  const waiting = {};
  let next = 0;
  window.__native = (id, value) => { waiting[id]?.(value); delete waiting[id]; };
  const later = fn => new Promise(done => { waiting[++next] = done; fn(next); });
  window.seraph = {
    status: async () => JSON.parse(Native.status()),
    search: query => later(id => Native.search(id, String(query))),
    download: async model => Native.download(model),
    start: async model => Native.start(model),
    stop: async () => Native.stop(),
    remove: async model => JSON.parse(Native.remove(model)),
    connectors: (name, args) => later(id => Native.connectors(id, String(name), JSON.stringify(args || {}))),
    update: (url, signature) => later(id => Native.update(id, url, signature)),
    ready: async () => Native.ready(),
    connect: () => later(id => Native.connect(id)),
    disconnect: () => later(id => Native.disconnect(id)),
    api: (name, args) => later(id => Native.api(id, name, JSON.stringify(args || {}))),
  };
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => Native.copy(String(text)) } });
  // Back closes whatever is open first
  window.__back = () => {
    const menu = document.querySelector('.menu');
    if (menu) { document.body.click(); return true; }
    if (document.body.classList.contains('drawer')) { document.body.classList.remove('drawer'); return true; }
    const panel = document.getElementById('modelpanel');
    if (panel) { panel.remove(); return true; }
    const overlay = document.getElementById('overlay');
    if (overlay && !overlay.hidden) { overlay.hidden = true; return true; }
    return false;
  };
})();
