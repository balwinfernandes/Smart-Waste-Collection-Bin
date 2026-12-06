// Smart Bin state machine, shared by every visitor.
// mode 'sim'    : no board yet. The server simulates the bin moving around the loop.
// mode 'device' : a real ESP32 reported in during the last DEVICE_TIMEOUT_MS. The server
//                 only stores calls and commands; the bin drives itself and reports back.

const NUM_DESKS = Number(process.env.NUM_DESKS || 3);
const LEG_MS = 4000;           // simulated time to drive from one marker to the next
const DESK_WAIT_MS = 15000;    // wait at a desk before leaving if nobody presses Done
const FULL_THRESHOLD = 80;     // % fill that counts as full
const LOW_BATT_V = 6.8;
const DEVICE_TIMEOUT_MS = 10000;
const STEP_MS = 200;           // simulation step
const MAX_CATCHUP_MS = 30 * 60 * 1000;

const MAX_DESKS = 16;
const defaultNames = (n) => ['Base'].concat(Array.from({ length: n }, (_, i) => 'Desk ' + (i + 1)));

function fresh(now) {
  return {
    v: 2, numDesks: NUM_DESKS, deskNames: defaultNames(NUM_DESKS), state: 'DOCKED', prev: 'DOCKED', position: 0, target: 0,
    called: Array(NUM_DESKS + 1).fill(false), fill: 12, fillValid: true, batteryV: 8.1,
    distanceCm: null, isFull: false, legT: now, deskT: now, pauseT: 0, t0: now, last: now,
    deviceSeen: 0, commands: [],
  };
}

const deviceOnline = (s, now) => s.deviceSeen && now - s.deviceSeen < DEVICE_TIMEOUT_MS;

// desks ahead of the bin, in driving order
function ahead(s) {
  const out = [];
  for (let k = 1; k <= s.numDesks; k++) {
    const p = (s.position + k) % (s.numDesks + 1);
    if (p !== 0 && s.called[p]) out.push(p);
  }
  return out;
}
function pick(s) {
  const a = ahead(s);
  return s.isFull || s.batteryV < LOW_BATT_V || !a.length ? 0 : a[0];
}

function leaveDesk(s, t) {
  if (s.fill >= FULL_THRESHOLD) s.isFull = true;
  s.target = pick(s);
  s.state = 'DRIVING';
  s.legT = t;
}

// advance the simulated bin from s.last to now
function simulate(s, now) {
  if (now - s.last > MAX_CATCHUP_MS) s.last = now - MAX_CATCHUP_MS;
  for (let t = s.last + STEP_MS; t <= now; t += STEP_MS) {
    switch (s.state) {
      case 'DOCKED':
        s.batteryV = Math.min(8.2, s.batteryV + 0.0004); // charging at base
        if (ahead(s).length && !s.isFull && s.batteryV >= LOW_BATT_V) {
          s.target = pick(s); s.state = 'DRIVING'; s.legT = t;
        }
        break;
      case 'DRIVING':
        if (t - s.legT >= LEG_MS) {
          s.position = (s.position + 1) % (s.numDesks + 1);
          s.legT = t;
          s.batteryV = Math.max(6.6, s.batteryV - 0.01);
          const serve = s.position !== 0 && s.called[s.position] && !s.isFull && s.batteryV >= LOW_BATT_V;
          if (serve) {
            s.state = 'AT_DESK'; s.called[s.position] = false; s.deskT = t; s.target = s.position;
            s.fill = Math.min(100, s.fill + 8 + Math.random() * 12); // someone drops waste
          } else if (s.position === 0 && pick(s) === 0) {
            s.target = 0; s.state = s.isFull ? 'FULL_AT_BASE' : 'DOCKED';
          } else {
            s.target = pick(s);
          }
        }
        break;
      case 'AT_DESK':
        if (t - s.deskT >= DESK_WAIT_MS) leaveDesk(s, t);
        break;
      default: // FULL_AT_BASE, PAUSED, ERROR wait for a button
        break;
    }
  }
  s.last = now;
}

const name = (s, i) => (s.deskNames && s.deskNames[i]) || (i === 0 ? 'Base' : 'Desk ' + i);

function stateText(s) {
  switch (s.state) {
    case 'DOCKED': return s.batteryV < LOW_BATT_V ? 'Docked: battery low' : 'Docked at base';
    case 'DRIVING': return s.target === 0 ? 'Returning to base' : 'Driving to ' + name(s, s.target);
    case 'AT_DESK': return 'Waiting at ' + name(s, s.position);
    case 'BLOCKED': return 'Stopped: something in front';
    case 'FULL_AT_BASE': return 'Full: waiting at base for the liner to be emptied';
    case 'PAUSED': return s.stopBy === 'public' ? 'Emergency stop pressed' : 'Stopped by staff';
    case 'ERROR': return 'Line lost: put the bin back on the tape';
    default: return s.state;
  }
}

function view(s, now) {
  return {
    state: s.state, stateText: stateText(s), position: s.position, target: s.target,
    queue: s.isFull ? s.called.map((c, i) => (c ? i : 0)).filter(Boolean) : ahead(s),
    fill: s.fillValid ? Math.round(s.fill) : null, fillValid: s.fillValid,
    batteryV: Math.round(s.batteryV * 100) / 100,
    batteryPct: Math.max(0, Math.min(100, Math.round(((s.batteryV - 6.6) / 1.8) * 100))),
    distanceCm: s.distanceCm, isFull: s.isFull, numDesks: s.numDesks, deskNames: s.deskNames, stopBy: s.state === 'PAUSED' ? s.stopBy || 'admin' : null, stopT: s.state === 'PAUSED' ? s.stopT || null : null,
    uptimeS: Math.round((now - s.t0) / 1000), mode: deviceOnline(s, now) ? 'device' : 'sim',
  };
}

// public buttons (anyone with the link): call a desk, or press Done at the desk
function publicAction(s, op, query, now) {
  const dev = deviceOnline(s, now);
  if (op === 'call') {
    const d = Number(query.desk);
    if (!Number.isInteger(d) || d < 1 || d > s.numDesks) return { ok: false, message: 'Unknown desk' };
    if (s.state === 'AT_DESK' && s.position === d) return { ok: false, message: 'The bin is already at ' + name(s, d) };
    if (s.called[d]) return { ok: true, message: name(s, d) + ' is already in the queue' };
    s.called[d] = true;
    if (!dev && s.state === 'DRIVING') s.target = pick(s); // a nearer desk ahead takes over
    return { ok: true, message: s.isFull || s.state === 'PAUSED'
      ? name(s, d) + ' queued; the bin will come when it is back in service'
      : name(s, d) + ' added to the queue' };
  }
  if (op === 'estop') { // anyone may STOP the bin; only staff can restart it
    if (dev) s.commands.push('stop');
    if (s.state !== 'PAUSED') { s.prev = s.state; s.state = 'PAUSED'; s.pauseT = now; }
    s.stopBy = 'public'; s.stopT = now;
    return { ok: true, message: 'Emergency stop: the bin is halted. Staff will restart it.' };
  }
  if (op === 'done') {
    if (s.state !== 'AT_DESK') return { ok: false, message: 'The bin is not at a desk' };
    if (dev) s.commands.push('done'); else leaveDesk(s, now);
    return { ok: true, message: 'Bin sent on' };
  }
  return { ok: false, message: 'Unknown command' };
}

// admin panel only (password checked by the API before this runs)
function adminAction(s, op, body, now) {
  const dev = deviceOnline(s, now);
  const send = (cmd) => s.commands.push(cmd);
  switch (op) {
    case 'check':
      return { ok: true, message: 'Signed in' };
    case 'stop':
      if (dev) send('stop');
      if (s.state !== 'PAUSED') { s.prev = s.state; s.state = 'PAUSED'; s.pauseT = now; }
      s.stopBy = 'admin'; s.stopT = now;
      return { ok: true, message: 'Emergency stop: bin halted' };
    case 'resume':
      if (dev) { send('resume'); s.stopBy = null; return { ok: true, message: 'Resumed' }; }
      if (s.state === 'PAUSED') {
        const gap = now - s.pauseT; s.legT += gap; s.deskT += gap; s.state = s.prev === 'PAUSED' ? 'DOCKED' : s.prev;
      } else if (s.state === 'ERROR') { s.state = 'DRIVING'; s.legT = now; }
      s.stopBy = null;
      return { ok: true, message: 'Resumed' };
    case 'reset':
      if (dev) send('reset');
      s.position = 0; s.target = 0; s.state = 'DOCKED'; s.legT = now;
      return { ok: true, message: 'Position reset to Base' };
    case 'calibrate':
      if (dev) { send('calibrate'); return { ok: true, message: 'Empty level saved' }; }
      s.fill = 0; return { ok: true, message: 'Empty level saved' };
    case 'emptied':
      if (dev) { send('emptied'); return { ok: true, message: 'Liner emptied; the bin will re-check its fill' }; }
      s.fill = 3; s.isFull = false;
      if (s.state === 'FULL_AT_BASE') s.state = 'DOCKED';
      return { ok: true, message: 'Liner emptied; fill reset' };
    case 'clear':
      s.called = s.called.map(() => false);
      if (!dev && s.state === 'DRIVING') s.target = pick(s);
      return { ok: true, message: 'All calls cleared' };
    case 'desks': {
      const names = Array.isArray(body.names) ? body.names.map((x) => String(x || '').trim().slice(0, 24)) : null;
      if (!names || names.length < 1 || names.length > MAX_DESKS) return { ok: false, message: 'Give between 1 and ' + MAX_DESKS + ' desks' };
      const n = names.length;
      s.deskNames = ['Base'].concat(names.map((x, k) => x || 'Desk ' + (k + 1)));
      if (n !== s.numDesks) {
        const old = s.called; s.called = Array(n + 1).fill(false);
        for (let k = 1; k <= Math.min(n, old.length - 1); k++) s.called[k] = old[k];
        s.numDesks = n;
        if (s.position > n) { s.position = 0; s.state = 'DOCKED'; }
        if (s.target > n) s.target = pick(s);
      }
      return { ok: true, message: 'Saved ' + n + ' desks' };
    }
    default:
      return { ok: false, message: 'Unknown admin command' };
  }
}

// the real ESP32 reports its status and collects calls + commands (for later)
function deviceSync(s, body, now) {
  const fields = ['state', 'position', 'target', 'fill', 'fillValid', 'batteryV', 'distanceCm', 'isFull'];
  for (const f of fields) if (body[f] !== undefined) s[f] = body[f];
  if (Array.isArray(body.served)) for (const d of body.served) if (s.called[d]) s.called[d] = false;
  s.deviceSeen = now;
  const commands = s.commands; s.commands = [];
  return { ok: true, called: s.called.map((c, i) => (c ? i : 0)).filter(Boolean), commands };
}

module.exports = { fresh, simulate, view, publicAction, adminAction, deviceSync, deviceOnline };
