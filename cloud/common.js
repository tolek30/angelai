// Used by both the PC host (host.js) and the Salad connector (salad.js).
const fs = require('fs');
const crypto = require('crypto');

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const hash = code => crypto.createHash('sha256').update(code).digest('hex');

// who is asking: only the fingerprints of access codes are stored
function owner(req, codesFile) {
  const code = /^Bearer (\S{10,100})$/.exec(req.headers.authorization || '')?.[1];
  if (!code) return null;
  const print = Buffer.from(hash(code));
  const found = readJson(codesFile, []).find(c => typeof c?.hash === 'string' && c.hash.length === print.length && crypto.timingSafeEqual(Buffer.from(c.hash), print));
  return found?.name || null;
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

module.exports = { readJson, hash, owner, over, clean };
