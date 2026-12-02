const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const cfg = require('../config');
const store = require('./session-store');

const SESSION_HOURS = 12;
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const sha256 = (value) => cfg.sessionSecret
  ? crypto.createHmac('sha256', cfg.sessionSecret).update(value).digest('hex')
  : crypto.createHash('sha256').update(value).digest('hex');

async function seedAdmin(email = cfg.adminEmail, password = cfg.adminPassword) {
  if (!email || !password) return null;
  const existing = await store.userByEmail(email);
  if (existing) return { id: existing.id, email: existing.email, role: existing.role };
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    return await store.insertUser({ email, password_hash: passwordHash, role: 'admin' });
  } catch (error) {
    if (error.code === '23505') {
      const raced = await store.userByEmail(email);
      if (raced) return { id: raced.id, email: raced.email, role: raced.role };
    }
    throw error;
  }
}

async function login(emailValue, password, ip = '') {
  const email = String(emailValue || '').trim().toLowerCase();
  const ipHash = sha256(String(ip));
  const now = Date.now();
  const previous = await store.getLoginAttempt(email, ipHash);
  if (previous && previous.locked_until && Date.parse(previous.locked_until) > now) {
    return { ok: false, limited: true };
  }
  const user = await store.userByEmail(email);
  const valid = user && await bcrypt.compare(String(password || ''), user.password_hash);
  if (!valid) {
    const windowStartedAt = previous && now - Date.parse(previous.window_started_at) < LOGIN_WINDOW_MS
      ? previous.window_started_at : new Date(now).toISOString();
    const failures = previous && windowStartedAt === previous.window_started_at ? Number(previous.failures) + 1 : 1;
    const lockedUntil = failures >= MAX_FAILURES ? new Date(now + LOGIN_WINDOW_MS).toISOString() : null;
    await store.saveLoginAttempt({ email, ip_hash: ipHash, failures, window_started_at: windowStartedAt, locked_until: lockedUntil, updated_at: new Date(now).toISOString() });
    return { ok: false, limited: Boolean(lockedUntil) };
  }
  await store.clearLoginAttempt(email, ipHash);
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now + SESSION_HOURS * 60 * 60_000).toISOString();
  await store.createSession({
    token_hash: sha256(token),
    admin_user_id: user.id,
    csrf_token: csrfToken,
    expires_at: expiresAt,
  });
  return { ok: true, token, csrfToken, expiresAt, user: { id: user.id, email: user.email, role: user.role } };
}

async function resolveSession(token) {
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = await store.findSession(tokenHash);
  if (!row || !row.admin_users) return null;
  await store.touchSession(tokenHash);
  return {
    id: row.admin_users.id,
    email: row.admin_users.email,
    role: row.admin_users.role,
    csrfToken: row.csrf_token,
    tokenHash,
  };
}

async function logout(session) {
  if (session && session.tokenHash) await store.revokeSession(session.tokenHash);
}

module.exports = { seedAdmin, login, resolveSession, logout, SESSION_HOURS };
