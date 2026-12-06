// One serverless function for every endpoint:
//   Public (anyone):  GET /api/status · POST /api/call?desk=N · POST /api/done · POST /api/estop
//   Admin (password): POST /api/admin?op=check|stop|resume|reset|calibrate|emptied|clear|desks
//                     header x-admin-key = ADMIN_PASSWORD
//   Board (later):    POST /api/device   header x-device-key = DEVICE_KEY

const crypto = require('crypto');
const bin = require('../lib/bin');
const store = require('../lib/store');

function sameSecret(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') { try { return JSON.parse(req.body || '{}'); } catch { return {}; } }
  return req.body;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const name = String((req.query && req.query.action) || '').toLowerCase();
  const now = Date.now();
  try {
    let s = await store.load();
    // Only write back when something real changed: an idle bin being watched costs 1 read per poll, not 2.
    const unchanged = (x) => JSON.stringify(Object.assign({}, x, { last: 0 }));
    const before = s && s.v === 2 ? unchanged(s) : '';
    if (!before) s = bin.fresh(now);
    if (!bin.deviceOnline(s, now)) bin.simulate(s, now);
    else s.last = now;

    let out;
    if (name === 'status') {
      out = bin.view(s, now);
      out.persistent = store.persistent();
    } else if (name === 'call' || name === 'done' || name === 'estop') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Use POST' });
      out = bin.publicAction(s, name, req.query || {}, now);
    } else if (name === 'admin') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Use POST' });
      if (!process.env.ADMIN_PASSWORD) return res.status(503).json({ ok: false, message: 'Admin password is not set on the server (ADMIN_PASSWORD)' });
      if (!sameSecret(req.headers['x-admin-key'], process.env.ADMIN_PASSWORD)) {
        await new Promise((r) => setTimeout(r, 400)); // slow down guessing
        return res.status(401).json({ ok: false, message: 'Wrong admin password' });
      }
      out = bin.adminAction(s, String(req.query.op || ''), readBody(req), now);
    } else if (name === 'device') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Use POST' });
      if (!sameSecret(req.headers['x-device-key'], process.env.DEVICE_KEY)) return res.status(401).json({ ok: false, message: 'Bad device key' });
      out = bin.deviceSync(s, readBody(req), now);
    } else {
      return res.status(404).json({ ok: false, message: 'Unknown endpoint' });
    }
    if (unchanged(s) !== before) await store.save(s);
    return res.status(200).json(out);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, message: 'Server error' });
  }
};
