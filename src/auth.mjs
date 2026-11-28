import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './http.mjs';

const deriveKey = promisify(scrypt);
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const HASH_FORMAT = /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{128})$/;
const COOKIE_NAME = 'rock_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const DUMMY_SALT = randomBytes(16);
const DUMMY_KEY = Buffer.alloc(64);

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u.test(email) ? email : '';
}

function validNewPassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 128;
}

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string') throw new HttpError(400, `${label} is required.`);
  const text = value.trim();
  if (!text || text.length > maxLength || /\p{Cc}/u.test(text)) {
    throw new HttpError(400, `Enter ${label.toLowerCase()} using up to ${maxLength} characters.`);
  }
  return text;
}

function normalizePhone(value) {
  const phone = requiredText(value, 'Salon phone number', 30);
  const digits = phone.replace(/\D/g, '').length;
  if (digits < 7 || digits > 15 || !/^\+?[0-9 ()-]+$/.test(phone)) {
    throw new HttpError(400, 'Enter a valid salon phone number.');
  }
  return phone;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, SCRYPT_OPTIONS);
  return `scrypt-v1:${salt.toString('hex')}:${key.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  const parts = HASH_FORMAT.exec(storedHash ?? '');
  const salt = parts ? Buffer.from(parts[1], 'hex') : DUMMY_SALT;
  const expected = parts ? Buffer.from(parts[2], 'hex') : DUMMY_KEY;
  const actual = await deriveKey(password, salt, 64, SCRYPT_OPTIONS);
  return timingSafeEqual(actual, expected) && Boolean(parts);
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function readSessionToken(req) {
  const cookies = req.headers.cookie?.split(';') ?? [];
  for (const cookie of cookies) {
    const [name, value] = cookie.trim().split('=');
    if (name === COOKIE_NAME && /^[A-Za-z0-9_-]{43}$/.test(value ?? '')) return value;
  }
  return null;
}

export function createAuth(db, { secureCookies = false } = {}) {
  const findAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin'");
  const findUser = db.prepare('SELECT id, email, password_hash AS passwordHash, role FROM users WHERE email = ?');
  const insertUser = db.prepare('INSERT INTO users (owner_name, email, password_hash, role) VALUES (?, ?, ?, ?)');
  const insertSalon = db.prepare('INSERT INTO salons (owner_id, name, location, phone) VALUES (?, ?, ?, ?)');
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const pruneSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const userForSession = db.prepare(`
    SELECT users.id, users.email, users.role
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function setSessionCookie(res, token, maxAge) {
    const secure = secureCookies ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`);
  }

  function newSession(userId) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    pruneSessions.run(now);
    insertSession.run(tokenHash(token), userId, now + SESSION_SECONDS * 1000);
    return token;
  }

  async function bootstrapAdmin(rawEmail, password) {
    if (findAdmin.get() || (rawEmail === undefined && password === undefined)) return;
    const email = normalizeEmail(rawEmail);
    if (!email || !validNewPassword(password)) {
      throw new Error('Set ADMIN_EMAIL to a valid email address and ADMIN_PASSWORD to a password with 12–128 characters.');
    }
    const passwordHash = await hashPassword(password);
    transaction(() => {
      if (findAdmin.get()) return;
      if (findUser.get(email)) {
        throw new Error('ADMIN_EMAIL is already registered. Set a different address for the admin account.');
      }
      insertUser.run('Administrator', email, passwordHash, 'admin');
    });
  }

  async function register(body, res) {
    const { ownerName, email: rawEmail, password, salonName, location, phone } = body;
    const name = requiredText(ownerName, 'Owner name', 100);
    const salon = requiredText(salonName, 'Salon name', 120);
    const area = requiredText(location, 'Location', 160);
    const salonPhone = normalizePhone(phone);
    const email = normalizeEmail(rawEmail);
    if (!email) throw new HttpError(400, 'Enter a valid email address.');
    if (!validNewPassword(password)) throw new HttpError(400, 'Use a password with 12–128 characters.');
    const passwordHash = await hashPassword(password);
    const { user, token } = transaction(() => {
      if (findUser.get(email)) throw new HttpError(409, 'An account already uses this email.');
      const id = Number(insertUser.run(name, email, passwordHash, 'owner').lastInsertRowid);
      insertSalon.run(id, salon, area, salonPhone);
      return { user: { id, email, role: 'owner' }, token: newSession(id) };
    });
    setSessionCookie(res, token, SESSION_SECONDS);
    return user;
  }

  async function login(body, res) {
    const { email: rawEmail, password } = body;
    const email = normalizeEmail(rawEmail);
    if (!email || typeof password !== 'string' || password.length > 128) {
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    const user = findUser.get(email);
    if (!await verifyPassword(password, user?.passwordHash)) {
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    const { id, role } = user;
    setSessionCookie(res, newSession(id), SESSION_SECONDS);
    return { id, email, role };
  }

  function getUser(req) {
    const token = readSessionToken(req);
    return token ? userForSession.get(tokenHash(token), Date.now()) ?? null : null;
  }

  function logout(req, res) {
    const token = readSessionToken(req);
    if (token) deleteSession.run(tokenHash(token));
    setSessionCookie(res, '', 0);
  }

  function requireRole(req, role) {
    const user = getUser(req);
    if (!user) throw new HttpError(401, 'Sign in to continue.');
    if (user.role !== role) throw new HttpError(403, 'Your account cannot access this page.');
    return user;
  }

  return { bootstrapAdmin, register, login, logout, getUser, requireRole };
}
