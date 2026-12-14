
// Lilmiklin FM - SMS OTP login + Neon PostgreSQL
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const ADMIN_NAME = (process.env.ADMIN_NAME || '').trim();
const ADMIN_PHONE = process.env.ADMIN_PHONE || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const MNOTIFY_API_KEY = process.env.MNOTIFY_API_KEY || '';
const SENDER = (process.env.MNOTIFY_SENDER || 'LilmiklinFM').slice(0, 11);
const SMS_API_URL = process.env.SMS_API_URL || 'https://api.mnotify.com/api/sms/quick';

const STATIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;

const STATIC_FILES = new Set(['index.html', 'manifest.json', 'sw.js', 'icon.svg']);

const OTP_MINUTES = 10;
const SESSION_DAYS = 14;
const MAX_CODE_TRIES = 5;
const WINDOW = 15 * 60 * 1000;
const REQUEST_COOLDOWN = 60 * 1000;
const REQUEST_WINDOW = 60 * 60 * 1000;
const MAX_REQUESTS = 5;

const DEFAULT_TEMPLATES = {
  welcome: 'Welcome to Lilmiklin FM, {name}! Thank you for choosing us.',
  booking: 'Hello {name}, your booking with Lilmiklin FM is confirmed for {date} at {time}. Details: {details}',
  announcement: 'Hello {name}, we have received your announcement request. Lilmiklin FM will contact you soon. Details: {details}',
};

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is missing. Add it in Render Environment.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
});

pool.on('error', err => console.error('DATABASE ERROR:', err.message));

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

  if (result.rows.length) {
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

  // Keep older account records compatible with this version.
  for (const u of db.users) {
    if (u.active === undefined) u.active = true;
    if (!u.salt) u.salt = crypto.randomBytes(16).toString('hex');
    if (!('act' in u)) u.act = null;
  }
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

// ---------- Helpers ----------

function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('233') && d.length === 12) d = '0' + d.slice(3);
  if (d.length === 9) d = '0' + d;
  return d;
}

const validPhone = p => /^0\d{9}$/.test(p);
const findByPhone = p => db.users.find(u => u.phone === p);
const findById = id => db.users.find(u => u.id === id);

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

function statusOf(u) {
  if (!u.active) return 'disabled';
  return (u.hash || u.verifiedAt) ? 'active' : 'pending';
}

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    role: u.role,
    status: statusOf(u),
    createdAt: u.createdAt,
    lastLogin: u.lastLogin || null,
  };
}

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
    verifiedAt: null,
    createdAt: new Date().toISOString(),
    lastLogin: null,
  };
}

// ---------- Sessions ----------

const sessions = new Map();

function newSession(u) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId: u.id,
    exp: Date.now() + SESSION_DAYS * 864e5,
  });
  return token;
}

function killSessions(userId, except) {
  for (const [token, session] of sessions) {
    if (session.userId === userId && token !== except) {
      sessions.delete(token);
    }
  }
}

function authUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const session = sessions.get(token);

  if (!session || session.exp < Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }

  const user = findById(session.userId);
  if (!user || !user.active) return null;

  return { user, token };
}

// ---------- Rate limiting ----------

const fails = new Map();
const codeRequests = new Map();

function limited(key) {
  const f = fails.get(key);
  return !!(f && f.until > Date.now());
}

function recordFail(key) {
  const now = Date.now();
  let f = fails.get(key);

  if (!f || now - f.first > WINDOW) {
    f = { n: 0, first: now, until: 0 };
  }

  f.n++;
  if (f.n >= 8) f.until = now + WINDOW;
  fails.set(key, f);
}

function clearFails(key) {
  fails.delete(key);
}

// ---------- SMS ----------

async function sendSms(phone, message, isOtp = false) {
  if (!MNOTIFY_API_KEY) {
    console.log('[SMS] MNOTIFY_API_KEY is not configured.');
    return { status: 'failed', error: 'SMS API key is not configured.' };
  }

  try {
    const response = await fetch(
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
          ...(isOtp ? { sms_type: 'otp' } : {}),
        }),
      }
    );

    const body = await response.json().catch(() => ({}));

    if (response.ok && body.status !== 'error') {
      return { status: 'sent' };
    }

    console.error('mNotify SMS error:', response.status, body.message || '');
    return {
      status: 'failed',
      error: body.message || `SMS provider returned HTTP ${response.status}`,
    };
  } catch (error) {
    console.error('SMS request failed:', error.message);
    return { status: 'failed', error: 'Could not connect to the SMS provider.' };
  }
}

async function issueCode(u) {
  const code = String(crypto.randomInt(100000, 1000000));

  u.act = {
    hash: hmac(u.salt, code),
    expires: Date.now() + OTP_MINUTES * 60 * 1000,
    tries: 0,
  };

  await save();

  const sms = await sendSms(
    u.phone,
    `Lilmiklin FM login code: ${code}. It expires in ${OTP_MINUTES} minutes. Do not share this code.`,
    true
  );

  if (sms.status !== 'sent') {
    u.act = null;
    await save();
  }

  return sms;
}

async function ensureAdmin() {
  const phone = normPhone(ADMIN_PHONE);

  if (!ADMIN_NAME || !validPhone(phone)) {
    throw new Error('Set valid ADMIN_NAME and ADMIN_PHONE in Render Environment.');
  }

  let admin = db.users.find(u => u.role === 'admin');

  if (!admin) {
    admin = makeUser(ADMIN_NAME, phone, 'admin');
    db.users.push(admin);

    if (ADMIN_PASSWORD) {
      setPassword(admin, ADMIN_PASSWORD);
      admin.verifiedAt = new Date().toISOString();
      await save();
      console.log('Owner account created.');
    } else {
      await save();
      console.log('Owner account created. Request a login code from the login screen.');
    }
  }
}

// ---------- HTTP helpers ----------

function readBody(req, max = 1e5) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > max) {
        reject(new Error('Request too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};

const fill = (template, record) =>
  template.replace(/\{(\w+)\}/g, (_, key) => String(record[key] ?? ''));

async function sendFor(record, kinds) {
  for (const kind of kinds) {
    const result = await sendSms(
      record.phone,
      fill(db.templates[kind], record)
    );
    record.sms.push({
      kind,
      ...result,
      at: new Date().toISOString(),
    });
  }
}

// ---------- API ----------

async function api(req, res, p, m) {
  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'ip';

  // Request SMS login code.
  if (p === '/api/request-code' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);

    if (!validPhone(phone)) {
      return json(res, 400, { error: 'Enter a valid Ghana phone number.' });
    }

    const key = ip + '|' + phone;
    const now = Date.now();

    let request = codeRequests.get(key);

    if (!request || now - request.first >= REQUEST_WINDOW) {
      request = { first: now, count: 0, last: 0 };
    }

    if (request.count >= MAX_REQUESTS) {
      return json(res, 429, { error: 'Too many code requests. Try again later.' });
    }

    if (now - request.last < REQUEST_COOLDOWN) {
      return json(res, 429, { error: 'Please wait one minute before requesting another code.' });
    }

    request.count++;
    request.last = now;
    codeRequests.set(key, request);

    const u = findByPhone(phone);

    // Do not reveal whether a phone number has an account.
    if (!u || !u.active) {
      return json(res, 200, {
        ok: true,
        message: 'If this number has an active staff account, a login code will be sent.',
      });
    }

    const sms = await issueCode(u);

    if (sms.status !== 'sent') {
      return json(res, 503, {
        error: 'The login code could not be sent. Please contact the administrator.',
      });
    }

    return json(res, 200, {
      ok: true,
      message: 'Login code sent. Check your SMS messages.',
    });
  }

  // Verify SMS code and log in.
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    const code = String(b.code || '').trim();
    const key = ip + '|' + phone;

    if (limited(key)) {
      return json(res, 429, { error: 'Too many attempts. Wait 15 minutes and try again.' });
    }

    const u = findByPhone(phone);

    if (!u || !u.active || !u.act) {
      recordFail(key);
      return json(res, 401, { error: 'Invalid or expired code. Request a new code.' });
    }

    if (u.act.expires < Date.now()) {
      u.act = null;
      await save();
      recordFail(key);
      return json(res, 401, { error: 'Your code has expired. Request a new code.' });
    }

    if (u.act.tries >= MAX_CODE_TRIES) {
      u.act = null;
      await save();
      recordFail(key);
      return json(res, 429, { error: 'Too many wrong codes. Request a new code.' });
    }

    if (!/^\d{6}$/.test(code) || !safeEq(hmac(u.salt, code), u.act.hash)) {
      u.act.tries++;
      await save();
      recordFail(key);
      return json(res, 401, { error: 'Wrong code. Check your SMS and try again.' });
    }

    clearFails(key);
    u.act = null;
    u.verifiedAt = new Date().toISOString();
    u.lastLogin = new Date().toISOString();

    await save();

    return json(res, 200, {
      token: newSession(u),
      user: publicUser(u),
    });
  }

  // Old activation route is no longer used.
  if (p === '/api/activate' && m === 'POST') {
    return json(res, 410, {
      error: 'Password activation has been replaced. Use Send Code and Login.',
    });
  }

  // Everything below requires a logged-in user.
  const auth = authUser(req);
  if (!auth) return json(res, 401, { error: 'Not logged in' });

  const user = auth.user;
  const isAdmin = user.role === 'admin';

  const needAdmin = () => {
    if (isAdmin) return true;
    json(res, 403, { error: 'Only the admin can do this.' });
    return false;
  };

  if (p === '/api/me' && m === 'GET') {
    return json(res, 200, publicUser(user));
  }

  if (p === '/api/logout' && m === 'POST') {
    sessions.delete(auth.token);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/password' && m === 'POST') {
    const b = await readBody(req);

    if (String(b.password || '').length < 6) {
      return json(res, 400, { error: 'New password must be at least 6 characters.' });
    }

    if (user.hash && !checkPassword(user, b.current || '')) {
      return json(res, 400, { error: 'Current password is wrong.' });
    }

    setPassword(user, b.password);
    await save();
    return json(res, 200, { ok: true });
  }

  // Records.
  if (p === '/api/records' && m === 'GET') {
    const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').toLowerCase();

    const records = db.records.filter(r =>
      !q || [r.name, r.phone, r.type, r.details, r.date]
        .some(v => String(v || '').toLowerCase().includes(q))
    );

    return json(res, 200, records);
  }

  if (p === '/api/records' && m === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);

    if (!String(b.name || '').trim() || !validPhone(phone)) {
      return json(res, 400, { error: 'Enter a name and valid Ghana phone number.' });
    }

    const r = {
      id: crypto.randomUUID(),
      name: String(b.name).trim(),
      phone,
      type: b.type === 'announcement' ? 'announcement' : 'booking',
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
    const r = db.records.find(x => x.id === recordMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found.' });

    const b = await readBody(req);

    if (b.name !== undefined) r.name = String(b.name).trim();

    if (b.phone !== undefined) {
      const phone = normPhone(b.phone);
      if (!validPhone(phone)) return json(res, 400, { error: 'Invalid phone number.' });
      r.phone = phone;
    }

    if (b.date !== undefined) r.date = String(b.date);
    if (b.time !== undefined) r.time = String(b.time);
    if (b.details !== undefined) r.details = String(b.details);

    r.updatedAt = new Date().toISOString();
    r.updatedBy = user.name;

    if (b.resend) {
      await sendFor(r, [r.type === 'announcement' ? 'announcement' : 'booking']);
    }

    await save();
    return json(res, 200, r);
  }

  if (recordMatch && m === 'DELETE') {
    if (!needAdmin()) return;
    const index = db.records.findIndex(x => x.id === recordMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Record not found.' });

    db.records.splice(index, 1);
    await save();
    return json(res, 200, { ok: true });
  }

  const resendMatch = p.match(/^\/api\/records\/([^/]+)\/resend$/);

  if (resendMatch && m === 'POST') {
    const r = db.records.find(x => x.id === resendMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found.' });

    const b = await readBody(req);
    const kind = String(b.kind || (r.type === 'announcement' ? 'announcement' : 'booking'));

    if (!['welcome', 'booking', 'announcement'].includes(kind)) {
      return json(res, 400, { error: 'Invalid SMS type.' });
    }

    await sendFor(r, [kind]);
    await save();
    return json(res, 200, r);
  }

  // Templates.
  if (p === '/api/templates' && m === 'GET') {
    if (!needAdmin()) return;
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

  // Staff.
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
      return json(res, 400, { error: 'Enter a name and valid Ghana phone number.' });
    }

    if (!['staff', 'admin'].includes(role)) {
      return json(res, 400, { error: 'Invalid role.' });
    }

    if (findByPhone(phone)) {
      return json(res, 409, { error: 'This phone number already has an account.' });
    }

    const u = makeUser(name, phone, role);
    db.users.push(u);
    await save();

    const sms = await issueCode(u);
    return json(res, 201, { user: publicUser(u), sms });
  }

  const userCodeMatch = p.match(/^\/api\/users\/([^/]+)\/code$/);

  if (userCodeMatch && m === 'POST') {
    if (!needAdmin()) return;
    const u = findById(userCodeMatch[1]);

    if (!u || !u.active) {
      return json(res, 404, { error: 'Active staff account not found.' });
    }

    const sms = await issueCode(u);

    if (sms.status !== 'sent') {
      return json(res, 503, { error: 'Could not send the login code.' });
    }

    return json(res, 200, { sms });
  }

  const userMatch = p.match(/^\/api\/users\/([^/]+)$/);

  if (userMatch && m === 'PUT') {
    if (!needAdmin()) return;
    const u = findById(userMatch[1]);

    if (!u) return json(res, 404, { error: 'Staff account not found.' });
    if (u.id === user.id) return json(res, 400, { error: 'You cannot disable your own account.' });

    const b = await readBody(req);

    if (b.active === true || b.active === false) {
      u.active = b.active;
      if (!u.active) {
        u.act = null;
        killSessions(u.id);
      }
    }

    await save();
    return json(res, 200, publicUser(u));
  }

  if (userMatch && m === 'DELETE') {
    if (!needAdmin()) return;
    if (userMatch[1] === user.id) {
      return json(res, 400, { error: 'You cannot remove your own account.' });
    }

    const index = db.users.findIndex(u => u.id === userMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Staff account not found.' });

    killSessions(userMatch[1]);
    db.users.splice(index, 1);
    await save();
    return json(res, 200, { ok: true });
  }

  // Backup.
  if (p === '/api/backup' && m === 'GET') {
    if (!needAdmin()) return;
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Disposition': 'attachment; filename="lilmiklin-backup.json"',
    });
    return res.end(JSON.stringify(db, null, 2));
  }

  if (p === '/api/restore' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req, 5e6);

    if (!Array.isArray(b.users) || !Array.isArray(b.records)) {
      return json(res, 400, { error: 'Invalid backup file.' });
    }

    db = {
      users: b.users,
      records: b.records,
      templates: Object.assign({}, DEFAULT_TEMPLATES, b.templates || {}),
    };

    for (const u of db.users) {
      if (!u.salt) u.salt = crypto.randomBytes(16).toString('hex');
      if (!('act' in u)) u.act = null;
      if (u.active === undefined) u.active = true;
    }

    sessions.clear();
    await save();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'API route not found.' });
}

// ---------- Static server ----------

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.css': 'text/css',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname.startsWith('/api/')) {
      return await api(req, res, url.pathname, req.method);
    }

    const file = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);

    if (!STATIC_FILES.has(file)) {
      return json(res, 404, { error: 'Not found.' });
    }

    const filePath = path.join(STATIC_DIR, file);

    if (!fs.existsSync(filePath)) {
      return json(res, 404, { error: 'File not found.' });
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': file === 'index.html' ? 'no-cache' : 'public, max-age=3600',
    });

    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    console.error('Request error:', error.message);
    if (!res.headersSent) json(res, 500, { error: 'Server error.' });
  }
});

// ---------- Start ----------

async function start() {
  try {
    await initializeStorage();
    await ensureAdmin();

    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Lilmiklin FM is running on port ${PORT}`);
      console.log('Neon PostgreSQL connected.');
    });
  } catch (error) {
    console.error('Application startup failed:', error);
    process.exit(1);
  }
}

start();
