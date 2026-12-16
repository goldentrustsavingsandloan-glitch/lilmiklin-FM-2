// Lilmiklin FM - SMS OTP login + Neon PostgreSQL
// Features: bookings with status & payments, reminders, bulk SMS, activity log, mNotify balance
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const ADMIN_NAME = (process.env.ADMIN_NAME || '').trim();
const ADMIN_PHONE = process.env.ADMIN_PHONE || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const MNOTIFY_API_KEY = process.env.MNOTIFY_API_KEY || '';
const SENDER = (process.env.MNOTIFY_SENDER || 'LilmiklinFM').slice(0, 11);
const SMS_API_URL = process.env.SMS_API_URL || 'https://api.mnotify.com/api/sms/quick';
const REMINDERS_ON = (process.env.REMINDERS || 'on').toLowerCase() !== 'off';

const STATIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;

const STATIC_FILES = new Set([
  'index.html', 'manifest.json', 'sw.js', 'icon.svg',
  'logo.png', 'logo.jpg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
]);

// App icons and manifest are built into the server so no extra files are needed.
let ICON_DATA = {};
try { ICON_DATA = require('./assets.js'); } catch (e) { console.error('assets.js not loaded:', e.message); }
// Built-in copy of the logo, used if assets.js is missing.
if (!ICON_DATA['logo.jpg']) ICON_DATA['logo.jpg'] = `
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
UUUUBRRRQf/Z
`;
if (ICON_DATA['icon-192.png']) {
  ICON_DATA['icon-512.png'] = ICON_DATA['icon-192.png'];
  ICON_DATA['apple-touch-icon.png'] = ICON_DATA['icon-192.png'];
}
const ICONS = {};
for (const [name, data] of Object.entries(ICON_DATA)) ICONS[name] = Buffer.from(data.replace(/\s+/g, ''), 'base64');

const MANIFEST = JSON.stringify({
  name: 'Lilmiklin FM',
  short_name: 'Lilmiklin FM',
  description: 'Bookings, clients and SMS for Lilmiklin FM staff',
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'portrait',
  theme_color: '#624478',
  background_color: '#624478',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  ],
});

const OTP_MINUTES = 10;
const SESSION_DAYS = 14;
const MAX_CODE_TRIES = 5;
const WINDOW = 15 * 60 * 1000;
const REQUEST_COOLDOWN = 60 * 1000;
const REQUEST_WINDOW = 60 * 60 * 1000;
const MAX_REQUESTS = 5;
const STATUSES = ['pending', 'confirmed', 'completed', 'cancelled'];
const MAX_LOGS = 500;

const DEFAULT_TEMPLATES = {
  welcome: 'Welcome to Lilmiklin FM, {name}! Thank you for choosing us.',
  booking: 'Hello {name}, your booking with Lilmiklin FM is confirmed for {date} at {time}. Details: {details}',
  announcement: 'Hello {name}, we have received your announcement request. Lilmiklin FM will contact you soon. Details: {details}',
  reminder: 'Hello {name}, a reminder from Lilmiklin FM about your booking on {date} at {time}. Details: {details}',
  cancel: 'Hello {name}, your Lilmiklin FM booking for {date} at {time} has been cancelled. Please contact us to rebook.',
  cancelAnnouncement: 'Hello {name}, your Lilmiklin FM announcement request has been cancelled. Please contact us if this is a mistake.',
  restore: 'Hello {name}, good news! Your Lilmiklin FM booking for {date} at {time} has been restored and is confirmed. Details: {details}',
  restoreAnnouncement: 'Hello {name}, your Lilmiklin FM announcement request has been restored. We will contact you soon. Details: {details}',
  balanceReminder: 'Hello {name}, a friendly reminder from Lilmiklin FM: you have an outstanding balance of GHS {balance} for your booking on {date}. Thank you!',
  receipt: 'Hello {name}, we received your payment of GHS {amount} for Lilmiklin FM. Total paid: GHS {paid} of GHS {price}. Balance: GHS {balance}. Thank you!',
  thanks: 'Hello {name}, thank you for choosing Lilmiklin FM. We hope to serve you again soon!',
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
  logs: [],
  templates: { ...DEFAULT_TEMPLATES },
};

let saveQueue = Promise.resolve();

const money = v => Math.round(Math.max(0, Number(v) || 0) * 100) / 100;

function normRecord(r) {
  if (!Array.isArray(r.sms)) r.sms = [];
  r.price = money(r.price);
  r.paid = money(r.paid);
  if (r.type === 'announcement') {
    r.status = r.status === 'cancelled' ? 'cancelled' : 'completed';
  } else if (!STATUSES.includes(r.status)) {
    r.status = 'confirmed';
  }
  if (r.reminderSent === undefined) r.reminderSent = false;
}

function addLog(user, text) {
  db.logs.unshift({ at: new Date().toISOString(), by: user ? user.name : 'System', text });
  if (db.logs.length > MAX_LOGS) db.logs.length = MAX_LOGS;
}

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
  db.logs = Array.isArray(db.logs) ? db.logs : [];
  db.templates = Object.assign({}, DEFAULT_TEMPLATES, db.templates || {});

  for (const r of db.records) normRecord(r);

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
  ).catch(err => console.error('SAVE ERROR:', err.message));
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

const todayStr = () => new Date().toISOString().slice(0, 10);
const tomorrowStr = () => new Date(Date.now() + 864e5).toISOString().slice(0, 10);

// ---------- Sessions ----------

// Login tokens are signed, so they keep working after the server restarts or wakes up.
const SESSION_SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('lfm-session:' + (process.env.DATABASE_URL || 'local')).digest('hex');
const revoked = new Set();

const sign = (text) => crypto.createHmac('sha256', SESSION_SECRET).update(text).digest('hex').slice(0, 40);

function newSession(u) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  const body = `${u.id}.${u.sv || 0}.${exp}`;
  return `${body}.${sign(body)}`;
}

function killSessions(userId, except) {
  const u = findById(userId);
  if (u) u.sv = (u.sv || 0) + 1;
}

function authUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const parts = token.split('.');
  if (parts.length !== 4 || revoked.has(token)) return null;

  const [id, sv, exp, sig] = parts;
  const expected = sign(`${id}.${sv}.${exp}`);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(exp) < Date.now()) return null;

  const user = findById(id);
  if (!user || !user.active || (user.sv || 0) !== Number(sv)) return null;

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

// Reads the remaining SMS credits from mNotify.
async function getSmsBalance() {
  if (!MNOTIFY_API_KEY) return { error: 'MNOTIFY_API_KEY is not set in Render.' };

  const urls = [
    'https://api.mnotify.com/api/balance/sms',
    'https://api.mnotify.com/api/account/balance',
  ];
  let lastError = 'Could not read the balance from mNotify.';

  for (const base of urls) {
    try {
      const response = await fetch(`${base}?key=${encodeURIComponent(MNOTIFY_API_KEY)}`);
      const body = await response.json().catch(() => ({}));
      const raw = body.balance ?? body.sms_balance ?? (body.data && body.data.balance);
      const n = Number(raw);

      if (response.ok && body.status !== 'error' && raw !== undefined && Number.isFinite(n)) {
        const bonus = Number(body.bonus ?? (body.data && body.data.bonus) ?? 0);
        return { balance: n, bonus: Number.isFinite(bonus) ? bonus : 0, checkedAt: new Date().toISOString() };
      }

      lastError = body.message || `mNotify returned HTTP ${response.status}`;
    } catch (error) {
      lastError = 'Could not connect to mNotify.';
    }
  }

  console.error('mNotify balance error:', lastError);
  return { error: lastError };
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

const fill = (template, values) =>
  String(template || '').replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));

// Dates for a repeating booking: the first date plus later ones (UTC arithmetic, no time zones).
function seriesDates(first, repeat, count) {
  const dates = [first];
  const [y, m, d] = first.split('-').map(Number);

  for (let i = 1; i < count; i++) {
    let dt;
    if (repeat === 'monthly') {
      const t = new Date(Date.UTC(y, m - 1 + i, 1));
      const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
      dt = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last)));
    } else {
      dt = new Date(Date.UTC(y, m - 1, d + i * (repeat === 'biweekly' ? 14 : 7)));
    }
    dates.push(dt.toISOString().slice(0, 10));
  }
  return dates;
}

// Finds another active booking at the same date and time.
function findClash(id, date, time) {
  if (!date || !time) return null;
  return db.records.find(x =>
    x.id !== id && x.type === 'booking' && x.date === date && x.time === time &&
    x.status !== 'cancelled' && x.status !== 'completed'
  ) || null;
}

async function sendFor(record, kinds, extra) {
  for (const kind of kinds) {
    const values = Object.assign({}, record, {
      balance: Math.max(0, money(record.price) - money(record.paid)),
    }, extra || {});
    const result = await sendSms(record.phone, fill(db.templates[kind], values));
    record.sms.push({
      kind,
      ...result,
      at: new Date().toISOString(),
    });
  }
  if (record.sms.length > 30) record.sms = record.sms.slice(-30);
}

// ---------- Bulk SMS ----------

let bulkRunning = false;

function bulkRecipients(audience) {
  const map = new Map();
  const today = todayStr();

  for (const r of db.records) {
    if (!validPhone(r.phone)) continue;

    if (audience === 'upcoming') {
      const live = r.type === 'booking' && r.status !== 'cancelled' && r.status !== 'completed';
      if (!live || !r.date || r.date < today) continue;
    }

    if (!map.has(r.phone)) map.set(r.phone, { phone: r.phone, name: r.name });
  }

  return [...map.values()];
}

async function runBulk(recipients, message, by) {
  bulkRunning = true;
  let sent = 0;
  let failed = 0;
  let index = 0;

  async function worker() {
    while (index < recipients.length) {
      const person = recipients[index++];
      const result = await sendSms(person.phone, fill(message, { name: person.name, phone: person.phone }));
      if (result.status === 'sent') sent++; else failed++;
    }
  }

  try {
    await Promise.all(Array.from({ length: 5 }, worker));
  } finally {
    bulkRunning = false;
    addLog(null, `Bulk SMS by ${by} finished: ${sent} sent, ${failed} failed.`);
    await save();
  }
}

// ---------- Reminders ----------

let remindersRunning = false;

async function runReminders() {
  if (!REMINDERS_ON || remindersRunning) return;

  const now = new Date();
  const hour = now.getUTCHours(); // Ghana is on UTC all year.
  if (hour < 8 || hour >= 20) return; // Only text people in the daytime.

  remindersRunning = true;

  try {
    const today = todayStr();
    const tomorrow = tomorrowStr();
    const nowHm = now.toISOString().slice(11, 16);
    let changed = false;

    for (const r of db.records) {
      if (r.type !== 'booking' || r.reminderSent || !r.date) continue;
      if (r.status === 'cancelled' || r.status === 'completed') continue;

      const dueTomorrow = r.date === tomorrow;
      const dueToday = r.date === today && (!r.time || r.time > nowHm);
      if (!dueTomorrow && !dueToday) continue;

      await sendFor(r, ['reminder']);
      r.reminderSent = true;
      addLog(null, `Reminder SMS sent to ${r.name} for ${r.date}.`);
      changed = true;
    }

    if (changed) await save();
  } catch (error) {
    console.error('Reminder error:', error.message);
  } finally {
    remindersRunning = false;
  }
}

// ---------- Daily summary to admins ----------

let summaryRunning = false;

async function runDailySummary() {
  if (process.env.SUMMARY === 'off' || summaryRunning) return;

  const hour = new Date().getUTCHours();
  if (hour < 7 || hour >= 20) return;

  const today = todayStr();
  if (db.lastSummary === today) return;

  summaryRunning = true;

  try {
    const active = r => r.type === 'booking' && r.status !== 'cancelled';
    const todays = db.records.filter(r => active(r) && r.date === today).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const tomorrow = db.records.filter(r => active(r) && r.date === tomorrowStr()).length;
    const pending = db.records.filter(r => r.type === 'booking' && r.status === 'pending').length;
    const owed = db.records
      .filter(r => r.type === 'booking' && r.status !== 'cancelled')
      .reduce((sum, r) => sum + Math.max(0, money(r.price) - money(r.paid)), 0);
    const bal = await getSmsBalance();

    const parts = [
      `Lilmiklin FM ${today}: ${todays.length} booking${todays.length === 1 ? '' : 's'} today` +
        (todays[0] && todays[0].time ? ` (first at ${todays[0].time})` : ''),
      `${tomorrow} tomorrow`,
      `${pending} pending`,
      `GHS ${owed.toFixed(2)} still owed`,
    ];
    if (bal && bal.balance !== undefined) parts.push(`SMS credits: ${bal.balance}`);

    const text = parts.join(', ') + '.';

    for (const u of db.users) {
      if (u.role === 'admin' && u.active && validPhone(u.phone)) {
        await sendSms(u.phone, text);
      }
    }

    db.lastSummary = today;
    addLog(null, 'Daily summary SMS sent to admins.');

    // Mondays: remind the admins to keep their own copy of the data.
    if (new Date().getUTCDay() === 1 && process.env.BACKUPREMIND !== 'off' && db.lastBackupNote !== today) {
      for (const u of db.users) {
        if (u.role === 'admin' && u.active && validPhone(u.phone)) {
          await sendSms(u.phone, 'Lilmiklin FM weekly reminder: open the app, tap Backup and download a copy of your data.');
        }
      }
      db.lastBackupNote = today;
      addLog(null, 'Weekly backup reminder sent to admins.');
    }

    await save();
  } catch (error) {
    console.error('Summary error:', error.message);
  } finally {
    summaryRunning = false;
  }
}

// ---------- API ----------

async function api(req, res, p, m) {
  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'ip';

  // Simple health check (useful for uptime monitors).
  if (p === '/api/health' && m === 'GET') {
    return json(res, 200, { ok: true });
  }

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
    addLog(u, 'Logged in.');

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
    revoked.add(auth.token);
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

  // SMS balance (admin only).
  if (p === '/api/sms-balance' && m === 'GET') {
    if (!needAdmin()) return;
    return json(res, 200, await getSmsBalance());
  }

  // Activity log (admin only).
  if (p === '/api/logs' && m === 'GET') {
    if (!needAdmin()) return;
    return json(res, 200, db.logs.slice(0, 300));
  }

  // Bulk SMS (admin only).
  if (p === '/api/bulk' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req);
    const message = String(b.message || '').trim();
    const audience = b.audience === 'upcoming' ? 'upcoming' : 'all';

    if (!message) return json(res, 400, { error: 'Type a message first.' });
    if (message.length > 459) return json(res, 400, { error: 'Message is too long (max 459 characters).' });
    if (bulkRunning) return json(res, 409, { error: 'A bulk SMS is still being sent. Wait a moment.' });

    const recipients = bulkRecipients(audience);
    if (!recipients.length) return json(res, 400, { error: 'No clients match this audience.' });
    if (recipients.length > 1000) return json(res, 400, { error: 'Too many recipients (max 1000).' });

    addLog(user, `Started bulk SMS to ${recipients.length} client(s) (${audience === 'upcoming' ? 'upcoming bookings' : 'all clients'}).`);
    await save();

    runBulk(recipients, message, user.name).catch(err => console.error('Bulk error:', err.message));
    return json(res, 200, { queued: recipients.length });
  }

  // Records.
  if (p === '/api/records' && m === 'GET') {
    const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').toLowerCase();

    const records = db.records.filter(r =>
      !q || [r.name, r.phone, r.type, r.details, r.date, r.status]
        .some(v => String(v || '').toLowerCase().includes(q))
    );

    return json(res, 200, records);
  }

  if (p === '/api/records' && m === 'POST') {
    const b = await readBody(req);
    // Stable client mutation ID makes offline-create retries idempotent.
    const clientMutationId = String(b.clientMutationId || '').slice(0, 100);
    if (clientMutationId) {
      const existing = db.records.find(x => x.clientMutationId === clientMutationId);
      if (existing) return json(res, 200, existing);
    }
    const phone = normPhone(b.phone);

    if (!String(b.name || '').trim() || !validPhone(phone)) {
      return json(res, 400, { error: 'Enter a name and valid Ghana phone number.' });
    }

    const type = b.type === 'announcement' ? 'announcement' : 'booking';

    const repeat = ['weekly', 'biweekly', 'monthly'].includes(b.repeat) ? b.repeat : '';
    const count = Math.min(12, Math.max(1, parseInt(b.count, 10) || 1));
    const dates = type === 'booking' && repeat && count > 1 && /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))
      ? seriesDates(String(b.date), repeat, count)
      : [String(b.date || '')];

    if (type === 'booking' && !b.force) {
      for (const d of dates) {
        const clash = findClash(null, d, String(b.time || ''));
        if (clash) {
          return json(res, 409, { conflict: true, error: `${clash.name} already has a booking on ${clash.date} at ${clash.time}.` });
        }
      }
    }

    const r = {
      id: crypto.randomUUID(),
      ...(clientMutationId ? {clientMutationId} : {}),
      name: String(b.name).trim(),
      phone,
      type,
      date: dates[0],
      time: String(b.time || ''),
      details: String(b.details || ''),
      status: type === 'announcement' ? 'completed' : (STATUSES.includes(b.status) ? b.status : 'confirmed'),
      price: money(b.price),
      paid: money(b.paid),
      reminderSent: false,
      createdAt: new Date().toISOString(),
      createdBy: user.name,
      sms: [],
    };

    db.records.unshift(r);

    // Later dates of a repeating booking. They get the usual reminder the day before.
    const later = [];
    for (const d of dates.slice(1)) {
      const copy = Object.assign({}, r, {
        id: crypto.randomUUID(), date: d, paid: 0, reminderSent: false, sms: [], seriesOf: r.id,
      });
      later.push(copy);
    }
    for (const c of later.reverse()) db.records.unshift(c);
    if (later.length) r.seriesOf = r.id;

    const kind = r.type === 'announcement' ? 'announcement' : 'welcome';
    await sendFor(r, [kind]);

    if (r.type === 'booking') await sendFor(r, ['booking']);

    addLog(user, `Added ${r.type} for ${r.name}${r.date ? ' on ' + r.date : ''}${later.length ? ' (+' + later.length + ' repeats)' : ''}.`);
    await save();
    return json(res, 201, r);
  }

  const recordMatch = p.match(/^\/api\/records\/([^/]+)$/);

  if (recordMatch && m === 'PUT') {
    const r = db.records.find(x => x.id === recordMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found.' });

    const b = await readBody(req);
    const before = { status: r.status, date: r.date, time: r.time, paid: money(r.paid) };

    if (r.type === 'booking' && !b.force) {
      const nextStatus = STATUSES.includes(b.status) ? b.status : r.status;
      const nextDate = b.date !== undefined ? String(b.date) : r.date;
      const nextTime = b.time !== undefined ? String(b.time) : r.time;
      const moved = nextDate !== r.date || nextTime !== r.time || (r.status === 'cancelled' && nextStatus !== 'cancelled');
      if (moved && nextStatus !== 'cancelled' && nextStatus !== 'completed') {
        const clash = findClash(r.id, nextDate, nextTime);
        if (clash) {
          return json(res, 409, { conflict: true, error: `${clash.name} already has a booking on ${clash.date} at ${clash.time}.` });
        }
      }
    }

    if (b.name !== undefined) r.name = String(b.name).trim();

    if (b.phone !== undefined) {
      const phone = normPhone(b.phone);
      if (!validPhone(phone)) return json(res, 400, { error: 'Invalid phone number.' });
      r.phone = phone;
    }

    if (b.date !== undefined) r.date = String(b.date);
    if (b.time !== undefined) r.time = String(b.time);
    if (b.details !== undefined) r.details = String(b.details);
    if (b.price !== undefined) r.price = money(b.price);
    if (b.paid !== undefined) r.paid = money(b.paid);

    if (r.type === 'booking' && b.status !== undefined && STATUSES.includes(b.status)) {
      r.status = b.status;
    }

    if (r.type === 'announcement' && (b.status === 'cancelled' || b.status === 'completed')) {
      r.status = b.status;
    }

    // A new date or time means the client should get a fresh reminder.
    if (r.date !== before.date || r.time !== before.time) r.reminderSent = false;

    r.updatedAt = new Date().toISOString();
    r.updatedBy = user.name;

    const cancelled = r.status === 'cancelled' && before.status !== 'cancelled';

    const restored = before.status === 'cancelled' && r.status !== 'cancelled';

    if (cancelled && b.notify !== false) {
      await sendFor(r, [r.type === 'announcement' ? 'cancelAnnouncement' : 'cancel']);
    }

    const added = money(r.paid) - before.paid;
    if (added > 0 && b.receipt) {
      await sendFor(r, ['receipt'], { amount: money(added).toFixed(2) });
    }

    if (r.type === 'booking' && r.status === 'completed' && before.status !== 'completed' && b.thanks) {
      await sendFor(r, ['thanks']);
    }

    if (restored && b.notify !== false) {
      await sendFor(r, [r.type === 'announcement' ? 'restoreAnnouncement' : 'restore']);
    }

    if (b.resend) {
      await sendFor(r, [r.type === 'announcement' ? 'announcement' : 'booking']);
    }

    addLog(user, cancelled
      ? `Cancelled ${r.type} for ${r.name}.`
      : restored ? `Restored ${r.type} for ${r.name}.`
      : `Edited ${r.type} for ${r.name}${r.status !== before.status ? ' (status: ' + r.status + ')' : ''}.`);

    await save();
    return json(res, 200, r);
  }

  if (recordMatch && m === 'DELETE') {
    if (!needAdmin()) return;
    const index = db.records.findIndex(x => x.id === recordMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Record not found.' });

    const removed = db.records[index];
    db.records.splice(index, 1);
    addLog(user, `Deleted ${removed.type} for ${removed.name}.`);
    await save();
    return json(res, 200, { ok: true });
  }

  const resendMatch = p.match(/^\/api\/records\/([^/]+)\/resend$/);

  if (resendMatch && m === 'POST') {
    const r = db.records.find(x => x.id === resendMatch[1]);
    if (!r) return json(res, 404, { error: 'Record not found.' });

    const b = await readBody(req);
    const kind = String(b.kind || (r.type === 'announcement' ? 'announcement' : 'booking'));

    if (!['welcome', 'booking', 'announcement', 'reminder', 'cancel', 'cancelAnnouncement', 'restore', 'restoreAnnouncement', 'balanceReminder', 'receipt', 'thanks'].includes(kind)) {
      return json(res, 400, { error: 'Invalid SMS type.' });
    }

    await sendFor(r, [kind], { amount: money(r.paid).toFixed(2) });
    addLog(user, `Resent ${kind} SMS to ${r.name}.`);
    await save();
    return json(res, 200, r);
  }

  // Balance reminders: text clients who still owe money.
  if (p === '/api/owing/send' && m === 'POST') {
    if (!needAdmin()) return;
    const b = await readBody(req);
    const ids = new Set(Array.isArray(b.ids) ? b.ids.map(String) : []);
    let sent = 0, failed = 0;

    for (const r of db.records) {
      if (!ids.has(r.id) || r.type !== 'booking' || r.status === 'cancelled') continue;
      if (money(r.price) - money(r.paid) <= 0 || !validPhone(r.phone)) continue;
      if (sent + failed >= 100) break;

      await sendFor(r, ['balanceReminder']);
      const last = r.sms[r.sms.length - 1];
      if (last && last.status === 'sent') sent++; else failed++;
    }

    addLog(user, `Sent ${sent} balance reminder SMS${failed ? ` (${failed} failed)` : ''}.`);
    await save();
    return json(res, 200, { sent, failed });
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

    addLog(user, 'Updated message templates.');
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
    addLog(user, `Added ${role} account for ${name}.`);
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
      addLog(user, `${u.active ? 'Enabled' : 'Disabled'} account for ${u.name}.`);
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

    const removed = db.users[index];
    killSessions(userMatch[1]);
    db.users.splice(index, 1);
    addLog(user, `Removed account for ${removed.name}.`);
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
      logs: Array.isArray(b.logs) ? b.logs : [],
      templates: Object.assign({}, DEFAULT_TEMPLATES, b.templates || {}),
    };

    for (const r of db.records) normRecord(r);

    for (const u of db.users) {
      if (!u.salt) u.salt = crypto.randomBytes(16).toString('hex');
      if (!('act' in u)) u.act = null;
      if (u.active === undefined) u.active = true;
    }

    addLog(null, `Backup restored by ${user.name}.`);
    db.users.forEach((x) => { x.sv = (x.sv || 0) + 1; });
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
  '.jpg': 'image/jpeg',
  '.css': 'text/css',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname.startsWith('/api/')) {
      return await api(req, res, url.pathname, req.method);
    }

    const file = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);

    if (ICONS[file]) {
      res.writeHead(200, { 'Content-Type': file.endsWith('.jpg') ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=86400' });
      return res.end(ICONS[file]);
    }

    if (file === 'sw.js') {
      // Cache the app shell only. API responses remain live and are never cached.
      const worker = `const CACHE_NAME='lilmiklin-fm-offline-v3';
const SHELL=['/','/manifest.json','/icon-192.png','/icon-512.png','/apple-touch-icon.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE_NAME).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==self.location.origin||u.pathname.startsWith('/api/'))return;if(r.mode==='navigate'){e.respondWith(fetch(r).then(res=>{if(res.ok)caches.open(CACHE_NAME).then(c=>c.put('/',res.clone()));return res;}).catch(()=>caches.match('/')));return;}e.respondWith(caches.match(r).then(hit=>hit||fetch(r).then(res=>{if(res.ok)caches.open(CACHE_NAME).then(c=>c.put(r,res.clone()));return res;})));});
`;
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
      return res.end(worker);
    }

    if (file === 'manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' });
      return res.end(MANIFEST);
    }

    if (!STATIC_FILES.has(file)) {
      return json(res, 404, { error: 'Not found.' });
    }

    const filePath = path.join(STATIC_DIR, file);

    if (!fs.existsSync(filePath)) {
      return json(res, 404, { error: 'File not found.' });
    }

    const type = MIME[path.extname(filePath)] || 'application/octet-stream';

    // Send the page compressed so it loads fast on slow mobile networks.
    if (file === 'index.html') {
      const raw = fs.readFileSync(filePath);
      const wantsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' };

      if (wantsGzip) {
        headers['Content-Encoding'] = 'gzip';
        const body = zlib.gzipSync(raw);
        headers['Content-Length'] = body.length;
        res.writeHead(200, headers);
        return res.end(body);
      }

      headers['Content-Length'] = raw.length;
      res.writeHead(200, headers);
      return res.end(raw);
    }

    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=3600',
    });

    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    console.error('Request error:', error.message);
    if (!res.headersSent) json(res, 500, { error: 'Server error.' });
  }
});

// ---------- Start ----------

async function start() {
  // Open the port first so Render sees the service as alive, then connect to the database.
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Lilmiklin FM is running on port ${PORT}`);
  });

  try {
    await initializeStorage();
    await ensureAdmin();
    console.log('Neon PostgreSQL connected.');

    if (REMINDERS_ON) {
      setTimeout(runReminders, 30 * 1000);
      setInterval(runReminders, 15 * 60 * 1000);
    }

    setTimeout(runDailySummary, 45 * 1000);
    setInterval(runDailySummary, 15 * 60 * 1000);
  } catch (error) {
    console.error('Application startup failed:', error);
    process.exit(1);
  }
}

start();
