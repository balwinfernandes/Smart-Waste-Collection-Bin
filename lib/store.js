// Where the shared bin state lives.
// With a free Upstash Redis database connected (Vercel > Storage), every visitor and every
// server instance sees the same bin. Without it, state is kept in memory, which works for a
// quick demo but can reset when Vercel starts a new server instance.

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const KEY = 'smartbin:state';

async function load() {
  if (!URL_ || !TOKEN) return globalThis.__smartbin || null;
  const r = await fetch(`${URL_}/get/${KEY}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  if (!r.ok) throw new Error('store read failed: ' + r.status);
  const j = await r.json();
  return j.result ? JSON.parse(j.result) : null;
}

async function save(state) {
  if (!URL_ || !TOKEN) { globalThis.__smartbin = state; return; }
  const r = await fetch(`${URL_}/set/${KEY}`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(state),
  });
  if (!r.ok) throw new Error('store write failed: ' + r.status);
}

const persistent = () => Boolean(URL_ && TOKEN);

module.exports = { load, save, persistent };
