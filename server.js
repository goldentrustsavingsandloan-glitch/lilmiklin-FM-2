// Lilmiklin FM staff app - zero-dependency Node server
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// The owner account. If ADMIN_PASSWORD is not set, the owner activates with an SMS code like everyone else.
const ADMIN_NAME = process.env.ADMIN_NAME || 'Adu Franklyn';
const ADMIN_PHONE = process.env.ADMIN_PHONE || '0543205741';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MNOTIFY_API_KEY = process.env.MNOTIFY_API_KEY || '';
const SENDER = (process.env.MNOTIFY_SENDER || 'LilmiklinFM').slice(0, 11);
// Endpoint is configurable in case the provider (mNotify / BMS) changes its address.
const SMS_API_URL = process.env.SMS_API_URL || 'https://api.mnotify.com/api/sms/quick';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
// Screen files live in ./public, or right next to server.js if uploaded without folders (e.g. from a phone).
const STATIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
const STATIC_FILES = new Set(['index.html', 'manifest.json', 'sw.js', 'icon.svg']); // nothing else is ever served

const CODE_HOURS = 48;
const SESSION_DAYS = 14;
const MAX_CODE_TRIES = 5;

const DEFAULT_TEMPLATES = {
  welcome: 'Welcome to Lilmiklin FM, {name}! Thank you for choosing us.',
  booking: 'Hello {name}, your booking with Lilmiklin FM is confirmed for {date} at {time}. Details: {details}',
  announcement: 'Hello {name}, we have received your announcement request. Lilmiklin FM will contact you soon. Details: {details}',
};

// ---------- Neon PostgreSQL storage ----------
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is missing. Add it in Render Environment.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

let db = {
  records: [],
  users: [],
  templates: { ...DEFAULT_TEMPLATES }
};

let saveQueue = Promise.resolve();

async function initializeStorage() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY,
      data JSONB NOT NULL
    )
  `);

  const result = await pool.query(
    'SELECT data FROM app_state WHERE id = 1'
  );

  if (result.rows.length > 0) {
    db = result.rows[0].data;
  } else {
    await pool.query(
      'INSERT INTO app_state (id, data) VALUES (1, $1)',
      [JSON.stringify(db)]
    );
  }

  db.records = db.records || [];
  db.users = db.users || [];
  db.templates = Object.assign(
    {},
    DEFAULT_TEMPLATES,
    db.templates || {}
  );
}

function save() {
  const snapshot = JSON.stringify(db);

  saveQueue = saveQueue.then(() =>
    pool.query(
      `INSERT INTO app_state (id, data)
       VALUES (1, $1)
       ON CONFLICT (id)
       DO UPDATE SET data = EXCLUDED.data`,
      [snapshot]
    )
  ).catch((error) => {
    console.error('Database save failed:', error);
  });

  return saveQueue;
}



// ---------- helpers ----------
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('233') && d.length === 12) d = '0' + d.slice(3);
  if (d.length === 9) d = '0' + d;
  return d;
}
const validPhone = (d) => /^0\d{9}$/.test(d);
const findByPhone = (phone) => db.users.find((u) => u.phone === phone);
const findById = (id) => db.users.find((u) => u.id === id);

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const hmac = (salt, code) => crypto.createHmac('sha256', salt).update(String(code)).digest('hex');
function setPassword(u, pw) {
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = crypto.scryptSync(String(pw), u.salt, 64).toString('hex');
}
function checkPassword(u, pw) {
  if (!u.hash) return false;
  return safeEq(crypto.scryptSync(String(pw), u.salt, 64).toString('hex'), u.hash);
}
const statusOf = (u) => (!u.active ? 'disabled' : u.hash ? 'active' : 'pending');
const publicUser = (u) => ({ id: u.id, name: u.name, phone: u.phone, role: u.role, status: statusOf(u), createdAt: u.createdAt, lastLogin: u.lastLogin || null });

function makeUser(name, phone, role) {
  return { id: crypto.randomUUID(), name, phone, role, active: true, salt: crypto.randomBytes(16).toString('hex'), hash: null, act: null, createdAt: new Date().toISOString(), lastLogin: null };
}

// The owner (first admin) is created on first start; run once the rest of the file is loaded.
async function ensureAdmin() {
  const phone = normPhone(ADMIN_PHONE);
  const admin = db.users.find((u) => u.role === 'admin');
  if (!admin) {
    const u = makeUser(ADMIN_NAME, phone, 'admin');
    db.users.push(u);
    if (ADMIN_PASSWORD) { setPassword(u, ADMIN_PASSWORD); save(); }
    else {
      const sms = await issueCode(u);
      console.log(`Owner account created for ${u.name} (${u.phone}). Activation code SMS: ${sms.status}${sms.error ? ' (' + sms.error + ')' : ''}.`);
    }
  } else if (process.env.RESET_ADMIN === 'yes') {
    const u = findByPhone(phone) || admin;
    u.active = true; u.role = 'admin';
    if (ADMIN_PASSWORD) { setPassword(u, ADMIN_PASSWORD); save(); console.log(`Password reset for ${u.name} (${u.phone}).`); }
    else { const sms = await issueCode(u); console.log(`New activation code sent to ${u.name} (${u.phone}): ${sms.status}.`); }
    console.log('Remove RESET_ADMIN now.');
  }
}

// ---------- sessions & rate limiting ----------
const sessions = new Map();
function newSession(u) {
  const t = crypto.randomBytes(24).toString('hex');
  sessions.set(t, { userId: u.id, exp: Date.now() + SESSION_DAYS * 864e5 });
  return t;
}
function killSessions(userId, except) {
  for (const [t, s] of sessions) if (s.userId === userId && t !== except) sessions.delete(t);
}
function authUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) return null;
  const user = findById(s.userId);
  if (!user || !user.active || !user.hash) return null;
  return { user, token };
}
const fails = new Map();
const WINDOW = 15 * 60 * 1000;
const limited = (k) => { const f = fails.get(k); return !!(f && f.until > Date.now()); };
function recordFail(k) {
  const now = Date.now();
  let f = fails.get(k);
  if (!f || now - f.first > WINDOW) f = { n: 0, first: now, until: 0 };
  f.n++;
  if (f.n >= 8) f.until = now + WINDOW;
  fails.set(k, f);
}
const clearFails = (k) => fails.delete(k);

// ---------- SMS ----------
async function sendSms(phone, message) {
  if (!MNOTIFY_API_KEY) {
    console.log(`[SIMULATED SMS] to ${phone}: ${message}`);
    return { status: 'simulated' };
  }
  try {
    const res = await fetch(`${SMS_API_URL}?key=${encodeURIComponent(MNOTIFY_API_KEY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: [phone], sender: SENDER, message, is_schedule: false, schedule_date: '' }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.status !== 'error') return { status: 'sent' };
    return { status: 'failed', error: body.message || `HTTP ${res.status}` };
  } catch (e) {
    return { status: 'failed', error: e.message };
  }
}
const fill = (tpl, r) => tpl.replace(/\{(\w+)\}/g, (_, k) => (r[k] ?? '').toString());
async function sendFor(record, kinds) {
  for (const kind of kinds) {
    const out = await sendSms(record.phone, fill(db.templates[kind], record));
    record.sms.push({ kind, ...out, at: new Date().toISOString() });
  }
}

// issues a fresh activation code (also used to reset a password)
async function issueCode(u) {
  const code = String(crypto.randomInt(100000, 1000000));
  u.hash = null;
  u.act = { hash: hmac(u.salt, code), expires: Date.now() + CODE_HOURS * 36e5, tries: 0 };
  killSessions(u.id);
  save();
  return sendSms(u.phone,
    `Hello ${u.name}, your Lilmiklin FM staff activation code is ${code}. Open the app, tap "Activate account" and enter your phone number, this code and a new password. Valid for ${CODE_HOURS} hours. Do not share it.`);
}

// ---------- http plumbing ----------
function readBody(req, max = 1e5) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > max) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.css': 'text/css' };

async function api(req, res, p, m) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'ip';

  // ----- public: login -----
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone), key = ip + '|' + phone;
    if (limited(key)) return json(res, 429, { error: 'Too many attempts. Please wait 15 minutes and try again.' });
    const u = findByPhone(phone);
    if (u && u.active && !u.hash) {
      recordFail(key);
      return json(res, 401, { error: 'This account is not activated yet. Tap "Activate account" and use the code sent by SMS.' });
    }
    if (!u || !u.active || !checkPassword(u, b.password || '')) {
      recordFail(key);
      return json(res, 401, { error: 'Wrong phone number or password' });
    }
    clearFails(key);
    u.lastLogin = new Date().toISOString();
    save();
    return json(res, 200, { token: newSession(u), user: publicUser(u) });
  }

  // ----- public: activate account with SMS code -----
  if (p === '/api/activate' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone), key = 'act|' + ip + '|' + phone;
    if (limited(key)) return json(res, 429, { error: 'Too many attempts. Please wait 15 minutes and try again.' });
    if (String(b.password || '').length < 6) return json(res, 400, { error: 'Password must be at least 6 characters' });
    const u = findByPhone(phone);
    const bad = (msg) => { recordFail(key); return json(res, 400, { error: msg || 'Invalid or expired code' }); };
    if (!u || !u.active || u.hash || !u.act) return bad();
    if (u.act.expires < Date.now()) return bad('This code has expired. Ask the admin to send a new one.');
    if (u.act.tries >= MAX_CODE_TRIES) return bad('Too many wrong codes. Ask the admin to send a new one.');
    if (!safeEq(hmac(u.salt, String(b.code || '').trim()), u.act.hash)) {
      u.act.tries++; save();
      return bad('Wrong code. Check the SMS and try again.');
    }
    clearFails(key);
    u.act = null;
    setPassword(u, b.password);
    u.lastLogin = new Date().toISOString();
    save();
    return json(res, 200, { token: newSession(u), user: publicUser(u) });
  }

  // ----- everything below needs a logged-in user -----
  const auth = authUser(req);
  if (!auth) return json(res, 401, { error: 'Not logged in' });
  const user = auth.user, isAdmin = user.role === 'admin';
  const needAdmin = () => { if (isAdmin) return true; json(res, 403, { error: 'Only the admin can do this' }); return false; };

  if (p === '/api/me' && m === 'GET') return json(res, 200, publicUser(user));
  if (p === '/api/logout' && m === 'POST') { sessions.delete(auth.token); return json(res, 200, { ok: true }); }

  if (p === '/api/password' && m === 'POST') {
    const b = await readBody(req), key = 'pw|' + user.id;
    if (limited(key)) return json(res, 429, { error: 'Too many attempts. Please wait 15 minutes.' });
    if (!checkPassword(user, b.current || '')) { recordFail(key); return json(res, 400, { error: 'Current password is wrong' }); }
    if (String(b.password || '').length < 6) return json(res, 400, { error: 'New password must be at least 6 characters' });
    clearFails(key);
    setPassword(user, b.password);
    killSessions(user.id, auth.token);
    save();
    return json(res, 200, { ok: true });
  }

  // ----- records -----
  if (p === '/api/records' && m === 'GET') return json(res, 200, db.records.slice().reverse());
  if (p === '/api/records' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    if (!String(b.name || '').trim()) return json(res, 400, { error: 'Client name is required' });
    if (!validPhone(phone)) return json(res, 400, { error: 'Enter a valid phone number, e.g. 0244123456' });
    const type = b.type === 'announcement' ? 'announcement' : 'booking';
    if (type === 'booking' && (!b.date || !b.time)) return json(res, 400, { error: 'Date and time are required for a booking' });
    const record = {
      id: crypto.randomUUID(), type, name: b.name.trim(), phone,
      details: String(b.details || '').trim(), date: b.date || '', time: b.time || '',
      createdAt: new Date().toISOString(), createdBy: user.name, createdById: user.id, sms: [],
    };
    await sendFor(record, ['welcome', type]);
    db.records.push(record);
    save();
    return json(res, 201, record);
  }
  let m2 = p.match(/^\/api\/records\/([\w-]+)(\/resend)?$/);
  if (m2) {
    const record = db.records.find((r) => r.id === m2[1]);
    if (!record) return json(res, 404, { error: 'Not found' });
    if (m2[2] && m === 'POST') { await sendFor(record, [record.type]); save(); return json(res, 200, record); }
    if (m === 'PUT') {
      const b = await readBody(req);
      if (b.phone !== undefined) {
        const ph = normPhone(b.phone);
        if (!validPhone(ph)) return json(res, 400, { error: 'Enter a valid phone number, e.g. 0244123456' });
        record.phone = ph;
      }
      for (const k of ['name', 'details', 'date', 'time']) if (b[k] !== undefined) record[k] = String(b[k]);
      if (b.resend) await sendFor(record, [record.type]);
      save();
      return json(res, 200, record);
    }
    if (m === 'DELETE') {
      if (!needAdmin()) return;
      db.records = db.records.filter((r) => r.id !== record.id);
      save();
      return json(res, 200, { ok: true });
    }
  }

  // ----- message templates -----
  if (p === '/api/templates') {
    if (m === 'GET') return json(res, 200, db.templates);
    if (m === 'PUT') {
      if (!needAdmin()) return;
      const b = await readBody(req);
      for (const k of Object.keys(DEFAULT_TEMPLATES)) if (typeof b[k] === 'string' && b[k].trim()) db.templates[k] = b[k];
      save();
      return json(res, 200, db.templates);
    }
  }

  // ----- backup & restore (admin only) -----
  if (p === '/api/backup' && m === 'GET') {
    if (!needAdmin()) return;
    const file = `lilmiklin-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${file}"` });
    return res.end(JSON.stringify({ app: 'lilmiklin-fm', version: 1, exportedAt: new Date().toISOString(), data: db }, null, 2));
  }
  if (p === '/api/restore' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req, 25e6);
    const d = b && b.data;
    const bad = (msg) => json(res, 400, { error: msg });
    if (!b || b.app !== 'lilmiklin-fm' || !d || typeof d !== 'object') return bad('That is not a Lilmiklin FM backup file');
    if (!Array.isArray(d.records) || !Array.isArray(d.users)) return bad('The backup file is incomplete');
    const goodUser = (u) => u && typeof u.id === 'string' && typeof u.name === 'string' && /^0\d{9}$/.test(u.phone || '') &&
      ['admin', 'staff'].includes(u.role) && typeof u.active === 'boolean' && typeof u.salt === 'string' && (u.hash === null || typeof u.hash === 'string');
    const goodRecord = (r) => r && typeof r.id === 'string' && ['booking', 'announcement'].includes(r.type) &&
      typeof r.name === 'string' && typeof r.phone === 'string' && Array.isArray(r.sms);
    if (!d.users.every(goodUser)) return bad('The staff list in the backup is damaged');
    if (!d.records.every(goodRecord)) return bad('The bookings list in the backup is damaged');
    if (new Set(d.users.map((u) => u.phone)).size !== d.users.length) return bad('The backup has duplicate staff phone numbers');
    if (!d.users.some((u) => u.role === 'admin' && u.active && u.hash)) return bad('The backup has no admin who can log in, so restoring it would lock everyone out');
    fs.writeFileSync(DATA_FILE + '.before-restore', JSON.stringify(db)); // safety copy of what is being replaced
    db.records = d.records;
    db.users = d.users;
    db.templates = Object.assign({}, DEFAULT_TEMPLATES, d.templates || {});
    save();
    sessions.clear(); // everyone logs in again
    return json(res, 200, { ok: true, records: db.records.length, users: db.users.length });
  }

  // ----- staff management (admin only) -----
  if (p === '/api/users' && m === 'GET') {
    if (!needAdmin()) return;
    return json(res, 200, db.users.map(publicUser));
  }
  if (p === '/api/users' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req);
    const name = String(b.name || '').trim(), phone = normPhone(b.phone);
    if (!name) return json(res, 400, { error: 'Name is required' });
    if (!validPhone(phone)) return json(res, 400, { error: 'Enter a valid phone number, e.g. 0244123456' });
    if (findByPhone(phone)) return json(res, 409, { error: 'A staff member with this phone number already exists' });
    const u = makeUser(name, phone, b.role === 'admin' ? 'admin' : 'staff');
    db.users.push(u);
    const sms = await issueCode(u);
    return json(res, 201, { user: publicUser(u), sms });
  }
  const m3 = p.match(/^\/api\/users\/([\w-]+)(\/code)?$/);
  if (m3) {
    if (!needAdmin()) return;
    const target = findById(m3[1]);
    if (!target) return json(res, 404, { error: 'Not found' });
    const self = target.id === user.id;
    const otherActiveAdmins = db.users.filter((u) => u.id !== target.id && u.role === 'admin' && u.active).length;

    if (m3[2] && m === 'POST') {
      if (self) return json(res, 400, { error: 'You cannot reset your own account here. Use Change password.' });
      if (!target.active) return json(res, 400, { error: 'Enable this account first' });
      const sms = await issueCode(target);
      return json(res, 200, { user: publicUser(target), sms });
    }
    if (m === 'PUT') {
      const b = await readBody(req);
      if (b.name !== undefined && String(b.name).trim()) target.name = String(b.name).trim();
      if (b.role !== undefined && b.role !== target.role) {
        if (self) return json(res, 400, { error: 'You cannot change your own role' });
        target.role = b.role === 'admin' ? 'admin' : 'staff';
      }
      if (b.active !== undefined && !!b.active !== target.active) {
        if (self) return json(res, 400, { error: 'You cannot disable your own account' });
        if (!b.active && target.role === 'admin' && otherActiveAdmins === 0) return json(res, 400, { error: 'There must be at least one active admin' });
        target.active = !!b.active;
        if (!target.active) killSessions(target.id);
      }
      save();
      return json(res, 200, publicUser(target));
    }
    if (m === 'DELETE') {
      if (self) return json(res, 400, { error: 'You cannot remove your own account' });
      if (target.role === 'admin' && otherActiveAdmins === 0) return json(res, 400, { error: 'There must be at least one active admin' });
      db.users = db.users.filter((u) => u.id !== target.id);
      killSessions(target.id);
      save();
      return json(res, 200, { ok: true });
    }
  }
  return json(res, 404, { error: 'Not found' });
}


async function startServer() {
  await initializeStorage();
  console.log('Neon database connected successfully.');

  await ensureAdmin();

  http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');

      if (url.pathname.startsWith('/api/')) {
        return await api(req, res, url.pathname, req.method);
      }

      const name = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
      const full = path.join(STATIC_DIR, name);

      if (!STATIC_FILES.has(name) || !fs.existsSync(full)) {
        res.writeHead(404);
        return res.end('Not found');
      }

      res.writeHead(200, {
        'Content-Type': MIME[path.extname(full)] || 'application/octet-stream'
      });

      fs.createReadStream(full).pipe(res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) {
        json(res, 500, { error: 'Server error' });
      } else {
        res.end();
      }
    }
  }).listen(PORT, () => {
    console.log(`Lilmiklin FM app running on port ${PORT}`);
    if (!MNOTIFY_API_KEY) {
      console.log('SMS are simulated because MNOTIFY_API_KEY is missing.');
    }
  });
}

startServer().catch((error) => {
  console.error('Application startup failed:', error);
  process.exit(1);
});


http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url.pathname, req.method);
    const name = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    const full = path.join(STATIC_DIR, name);
    if (!STATIC_FILES.has(name) || !fs.existsSync(full)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Server error' }); else res.end();
  }
}).listen(PORT, () => {
  console.log(`Lilmiklin FM app running on http://localhost:${PORT}`);
  if (!MNOTIFY_API_KEY) console.log('No MNOTIFY_API_KEY set: SMS are SIMULATED (printed here only).');
  console.log(`Owner/admin: ${ADMIN_NAME} (${normPhone(ADMIN_PHONE)})`);
});
