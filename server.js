
// Lilmiklin FM staff app - Node.js server with Neon PostgreSQL storage
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;

// Set these in Render > Environment before the first deployment.
const ADMIN_NAME = (process.env.ADMIN_NAME || '').trim();
const ADMIN_PHONE = process.env.ADMIN_PHONE || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const MNOTIFY_API_KEY = process.env.MNOTIFY_API_KEY || '';
const SENDER = (process.env.MNOTIFY_SENDER || 'LILMIKLINFM').slice(0, 11);
const SMS_API_URL = process.env.SMS_API_URL || 'https://api.mnotify.com/api/sms/quick';

const STATIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;
const STATIC_FILES = new Set(['index.html', 'manifest.json', 'sw.js', 'icon.svg']);

const CODE_HOURS = 48;
const SESSION_DAYS = 14;
const MAX_CODE_TRIES = 5;

const DEFAULT_TEMPLATES = {
  welcome: 'Welcome to Lilmiklin FM, {name}! Thank you for choosing us.',
  booking: 'Hello {name}, your booking with Lilmiklin FM is confirmed for {date} at {time}. Details: {details}',
  announcement: 'Hello {name}, we have received your announcement request. Lilmiklin FM will contact you soon. Details: {details}',
};

// ---------- Neon PostgreSQL storage ----------
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is missing. Add it in Render Environment.');
}

const dbUrl = process.env.DATABASE_URL;

try {
  const dbHost = new URL(dbUrl).hostname;
  console.log('DATABASE HOST:', dbHost);
} catch {
  console.error('DATABASE_URL is not a valid URL');
}

const pool = new Pool({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  console.error('DATABASE POOL ERROR:', err.message);
});

let db = {
  records: [],
  users: [],
  templates: { ...DEFAULT_TEMPLATES },
};

let saveQueue = Promise.resolve();

async function initializeStorage() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY,
      data JSONB NOT NULL
    )
  `);

  const result = await pool.query('SELECT data FROM app_state WHERE id = 1');

  if (result.rows.length > 0) {
    db = result.rows[0].data;
  } else {
    await pool.query(
      'INSERT INTO app_state (id, data) VALUES (1, $1)',
      [JSON.stringify(db)]
    );
  }

  db.records = Array.isArray(db.records) ? db.records : [];
  db.users = Array.isArray(db.users) ? db.users : [];
  db.templates = Object.assign({}, DEFAULT_TEMPLATES, db.templates || {});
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
  );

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
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const hmac = (salt, code) =>
  crypto.createHmac('sha256', salt).update(String(code)).digest('hex');

function setPassword(u, pw) {
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = crypto.scryptSync(String(pw), u.salt, 64).toString('hex');
}

function checkPassword(u, pw) {
  if (!u.hash) return false;
  return safeEq(
    crypto.scryptSync(String(pw), u.salt, 64).toString('hex'),
    u.hash
  );
}

const statusOf = (u) => (!u.active ? 'disabled' : u.hash ? 'active' : 'pending');

const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  phone: u.phone,
  role: u.role,
  status: statusOf(u),
  createdAt: u.createdAt,
  lastLogin: u.lastLogin || null,
});

function makeUser(name, phone, role) {
  return {
    id: crypto.randomUUID(),
    name,
    phone,
    role,
    active: true,
    salt: crypto.randomBytes(16).toString('hex'),
    hash: null,
    act: null,
    createdAt: new Date().toISOString(),
    lastLogin: null,
  };
}

// ---------- sessions & rate limiting ----------
const sessions = new Map();

function newSession(u) {
  const t = crypto.randomBytes(24).toString('hex');
  sessions.set(t, {
    userId: u.id,
    exp: Date.now() + SESSION_DAYS * 864e5,
  });
  return t;
}

function killSessions(userId, except) {
  for (const [t, s] of sessions) {
    if (s.userId === userId && t !== except) sessions.delete(t);
  }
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
const activationRequests = new Map();
const ACTIVATION_COOLDOWN = 60 * 1000;
const ACTIVATION_MAX_REQUESTS = 5;
const ACTIVATION_WINDOW = 60 * 60 * 1000;
const WINDOW = 15 * 60 * 1000;
const limited = (k) => {
  const f = fails.get(k);
  return !!(f && f.until > Date.now());
};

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
    const res = await fetch(
      `${SMS_API_URL}?key=${encodeURIComponent(MNOTIFY_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: [phone],
          sender: SENDER,
          message,
          is_schedule: false,
          schedule_date: '',
        }),
      }
    );

    const body = await res.json().catch(() => ({}));
    if (res.ok && body.status !== 'error') return { status: 'sent' };
    return { status: 'failed', error: body.message || `HTTP ${res.status}` };
  } catch (e) {
    return { status: 'failed', error: e.message };
  }
}

const fill = (tpl, r) =>
  tpl.replace(/\{(\w+)\}/g, (_, k) => (r[k] ?? '').toString());

async function sendFor(record, kinds) {
  for (const kind of kinds) {
    const out = await sendSms(record.phone, fill(db.templates[kind], record));
    record.sms.push({ kind, ...out, at: new Date().toISOString() });
  }
}

async function issueCode(u) {
  const code = String(crypto.randomInt(100000, 1000000));
  u.hash = null;
  u.act = {
    hash: hmac(u.salt, code),
    expires: Date.now() + CODE_HOURS * 36e5,
    tries: 0,
  };
  killSessions(u.id);
  await save();

  return sendSms(
    u.phone,
    `Hello ${u.name}, your Lilmiklin FM staff activation code is ${code}. Open the app, tap "Activate account" and enter your phone number, this code and a new password. Valid for ${CODE_HOURS} hours. Do not share it.`
  );
}

async function ensureAdmin() {
  const phone = normPhone(ADMIN_PHONE);

  if (!ADMIN_NAME || !validPhone(phone)) {
    throw new Error(
      'Set valid ADMIN_NAME and ADMIN_PHONE values in Render Environment before creating the owner account.'
    );
  }

  const admin = db.users.find((u) => u.role === 'admin');

  if (!admin) {
    const u = makeUser(ADMIN_NAME, phone, 'admin');
    db.users.push(u);

    if (ADMIN_PASSWORD) {
      setPassword(u, ADMIN_PASSWORD);
      await save();
      console.log(`Owner account created for ${u.name} (${u.phone}) with password login.`);
    } else {
      const sms = await issueCode(u);
      console.log(
        `Owner account created for ${u.name} (${u.phone}). Activation SMS status: ${sms.status}${sms.error ? ' (' + sms.error + ')' : ''}.`
      );
    }
  } else if (process.env.RESET_ADMIN === 'yes') {
    const u = findByPhone(phone) || admin;
    u.active = true;
    u.role = 'admin';

    if (ADMIN_PASSWORD) {
      setPassword(u, ADMIN_PASSWORD);
      await save();
      console.log(`Password reset for ${u.name} (${u.phone}).`);
    } else {
      const sms = await issueCode(u);
      console.log(`New activation code sent to ${u.name} (${u.phone}): ${sms.status}.`);
    }

    console.log('Remove RESET_ADMIN from Render Environment now.');
  }
}

// ---------- HTTP plumbing ----------
function readBody(req, max = 1e5) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > max) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(d || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.css': 'text/css',
};

async function api(req, res, p, m) {
  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'ip';

  // ----- public: login -----
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    const key = ip + '|' + phone;

    if (limited(key)) {
      return json(res, 429, {
        error: 'Too many attempts. Please wait 15 minutes and try again.',
      });
    }

    const u = findByPhone(phone);

    if (u && u.active && !u.hash) {
      recordFail(key);
      return json(res, 401, {
        error: 'This account is not activated yet. Tap "Activate account" and use the code sent by SMS.',
      });
    }

    if (!u || !u.active || !checkPassword(u, b.password || '')) {
      recordFail(key);
      return json(res, 401, { error: 'Wrong phone number or password' });
    }

    clearFails(key);
    u.lastLogin = new Date().toISOString();
    await save();
    return json(res, 200, { token: newSession(u), user: publicUser(u) });
  }
// ----- public: request a fresh activation code -----
if (p === '/api/activation-code' && m === 'POST') {
  const b = await readBody(req);
  const phone = normPhone(b.phone);
  const key = ip + '|' + phone;
  const now = Date.now();

  if (!validPhone(phone)) {
    return json(res, 400, { error: 'Enter a valid phone number.' });
  }

  const u = findByPhone(phone);

  if (!u || !u.active || u.hash) {
    return json(res, 400, {
      error: 'This account cannot be activated. Contact the administrator.'
    });
  }

  let request = activationRequests.get(key);

  if (!request || now - request.first >= ACTIVATION_WINDOW) {
    request = { first: now, count: 0, last: 0 };
  }

  if (request.count >= ACTIVATION_MAX_REQUESTS) {
    return json(res, 429, {
      error: 'Too many activation requests. Try again later.'
    });
  }

  if (now - request.last < ACTIVATION_COOLDOWN) {
    return json(res, 429, {
      error: 'Please wait one minute before requesting another code.'
    });
  }

  request.count++;
  request.last = now;
  activationRequests.set(key, request);

  const sms = await issueCode(u);

  if (sms.status !== 'sent') {
    return json(res, 503, {
      error: 'The activation SMS could not be sent. Please contact the administrator.',
      smsStatus: sms.status
    });
  }

  return json(res, 200, {
    ok: true,
    message: 'A new activation code has been sent.'
  });
}
  // ----- public: activate account with SMS code -----
  if (p === '/api/activate' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    const key = 'act|' + ip + '|' + phone;

    if (limited(key)) {
      return json(res, 429, {
        error: 'Too many attempts. Please wait 15 minutes and try again.',
      });
    }

    if (String(b.password || '').length < 6) {
      return json(res, 400, { error: 'Password must be at least 6 characters' });
    }

    const u = findByPhone(phone);
    const bad = (msg) => {
      recordFail(key);
      return json(res, 400, { error: msg || 'Invalid or expired code' });
    };

    if (!u || !u.active || u.hash || !u.act) return bad();
    if (u.act.expires < Date.now()) {
      return bad('This code has expired. Ask the admin to send a new one.');
    }
    if (u.act.tries >= MAX_CODE_TRIES) {
      return bad('Too many wrong codes. Ask the admin to send a new one.');
    }

    if (!safeEq(hmac(u.salt, String(b.code || '').trim()), u.act.hash)) {
      u.act.tries++;
      await save();
      return bad('Wrong code. Check the SMS and try again.');
    }

    clearFails(key);
    u.act = null;
    setPassword(u, b.password);
    u.lastLogin = new Date().toISOString();
    await save();
    return json(res, 200, { token: newSession(u), user: publicUser(u) });
  }

  // ----- everything below needs a logged-in user -----
  const auth = authUser(req);
  if (!auth) return json(res, 401, { error: 'Not logged in' });

  const user = auth.user;
  const isAdmin = user.role === 'admin';
  const needAdmin = () => {
    if (isAdmin) return true;
    json(res, 403, { error: 'Only the admin can do this' });
    return false;
  };

  if (p === '/api/me' && m === 'GET') return json(res, 200, publicUser(user));

  if (p === '/api/logout' && m === 'POST') {
    sessions.delete(auth.token);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/password' && m === 'POST') {
    const b = await readBody(req);
    const key = 'pw|' + user.id;

    if (limited(key)) {
      return json(res, 429, { error: 'Too many attempts. Please wait 15 minutes.' });
    }
    if (!checkPassword(user, b.current || '')) {
      recordFail(key);
      return json(res, 400, { error: 'Current password is wrong' });
    }
    if (String(b.password || '').length < 6) {
      return json(res, 400, { error: 'New password must be at least 6 characters' });
    }

    clearFails(key);
    setPassword(user, b.password);
    killSessions(user.id, auth.token);
    await save();
    return json(res, 200, { ok: true });
  }

// ----- client records -----
  if (p === '/api/records' && m === 'GET') {
    const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '')
      .toLowerCase();

    const records = db.records.filter((r) =>
      !q ||
      [r.name, r.phone, r.type, r.details, r.date]
        .some((v) => String(v || '').toLowerCase().includes(q))
    );

    return json(res, 200, records);
  }

  if (p === '/api/records' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);

    if (!b.name || !validPhone(phone)) {
      return json(res, 400, { error: 'Enter a name and valid Ghana phone number' });
    }

    const r = {
      id: crypto.randomUUID(),
      name: String(b.name).trim(),
      phone,
      type: String(b.type || 'booking'),
      date: String(b.date || ''),
      time: String(b.time || ''),
      details: String(b.details || ''),
      createdAt: new Date().toISOString(),
      createdBy: user.name,
      sms: [],
    };

    db.records.unshift(r);

    const kind = r.type === 'announcement' ? 'announcement' : 'welcome';
    await sendFor(r, [kind]);

    if (r.type === 'booking') await sendFor(r, ['booking']);

    await save();
    return json(res, 201, r);
  }

  const recordMatch = p.match(/^\/api\/records\/([^/]+)$/);

  if (recordMatch && m === 'PUT') {
    const r = db.records.find((x) => x.id === recordMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found' });

    const b = await readBody(req);
    if (b.name !== undefined) r.name = String(b.name).trim();
    if (b.phone !== undefined) {
      const phone = normPhone(b.phone);
      if (!validPhone(phone)) return json(res, 400, { error: 'Invalid phone number' });
      r.phone = phone;
    }
    if (b.type !== undefined) r.type = String(b.type);
    if (b.date !== undefined) r.date = String(b.date);
    if (b.time !== undefined) r.time = String(b.time);
    if (b.details !== undefined) r.details = String(b.details);

    r.updatedAt = new Date().toISOString();
    r.updatedBy = user.name;
    await save();
    return json(res, 200, r);
  }

  if (recordMatch && m === 'DELETE') {
    if (!needAdmin()) return;
    const index = db.records.findIndex((x) => x.id === recordMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Record not found' });
    db.records.splice(index, 1);
    await save();
    return json(res, 200, { ok: true });
  }

  const resendMatch = p.match(/^\/api\/records\/([^/]+)\/resend$/);

  if (resendMatch && m === 'POST') {
    const r = db.records.find((x) => x.id === resendMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found' });

    const b = await readBody(req);
    const kind = String(b.kind || 'welcome');
    if (!['welcome', 'booking', 'announcement'].includes(kind)) {
      return json(res, 400, { error: 'Invalid SMS type' });
    }

    await sendFor(r, [kind]);
    await save();
    return json(res, 200, r);
  }

  // ----- SMS templates -----
  if (p === '/api/templates' && m === 'GET') {
    return json(res, 200, db.templates);
  }

  if (p === '/api/templates' && m === 'PUT') {
    if (!needAdmin()) return;
    const b = await readBody(req);

    for (const key of Object.keys(DEFAULT_TEMPLATES)) {
      if (typeof b[key] === 'string') db.templates[key] = b[key];
    }

    await save();
    return json(res, 200, db.templates);
  }

  // ----- staff management -----
  if (p === '/api/users' && m === 'GET') {
    if (!needAdmin()) return;
    return json(res, 200, db.users.map(publicUser));
  }

  if (p === '/api/users' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const phone = normPhone(b.phone);
    const role = String(b.role || 'staff');

    if (!name || !validPhone(phone)) {
      return json(res, 400, { error: 'Enter a name and valid Ghana phone number' });
    }
    if (!['staff', 'admin'].includes(role)) {
      return json(res, 400, { error: 'Invalid role' });
    }
    if (findByPhone(phone)) {
      return json(res, 409, { error: 'This phone number already has an account' });
    }

    const u = makeUser(name, phone, role);
    db.users.push(u);
    const sms = await issueCode(u);
    await save();

    return json(res, 201, {
      user: publicUser(u),
      activationSms: sms.status,
    });
  }

  const userMatch = p.match(/^\/api\/users\/([^/]+)$/);

  if (userMatch && m === 'DELETE') {
    if (!needAdmin()) return;
    if (userMatch[1] === user.id) {
      return json(res, 400, { error: 'You cannot delete your own account' });
    }

    const index = db.users.findIndex((u) => u.id === userMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Staff account not found' });

    killSessions(userMatch[1]);
    db.users.splice(index, 1);
    await save();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'API route not found' });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const m = req.method;

    if (p.startsWith('/api/')) {
      return await api(req, res, p, m);
    }

    const file = p === '/' ? 'index.html' : path.basename(p);
    if (!STATIC_FILES.has(file)) {
      return json(res, 404, { error: 'Not found' });
    }

    const filePath = path.join(STATIC_DIR, file);
    if (!fs.existsSync(filePath)) {
      return json(res, 404, { error: 'File not found' });
    }

    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': file === 'index.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    console.error('Request error:', e);
    if (!res.headersSent) json(res, 500, { error: 'Server error' });
  }
});

// ---------- start application ----------
async function start() {
  try {
    await initializeStorage();
    await ensureAdmin();

    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Lilmiklin FM app is running on port ${PORT}`);
      console.log('Neon PostgreSQL database connected.');
    });
  } catch (error) {
    console.error('Application startup failed:', error);
    process.exit(1);
  }
}

start();
