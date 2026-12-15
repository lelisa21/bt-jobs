import crypto from 'node:crypto';
function cookies(req) {
  const result = {};
  for (const piece of String(req.headers.cookie || '').split(';')) {
    const index = piece.indexOf('=');
    if (index < 0) continue;
    try { result[piece.slice(0, index).trim()] = decodeURIComponent(piece.slice(index + 1).trim()); } catch {}
  }
  return result;
}

function createApiAuth(authService, { secure = process.env.NODE_ENV !== 'test' } = {}) {
  const cookieName = 'bikat_session';
  const cookieOptions = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${12 * 60 * 60}${secure ? '; Secure' : ''}`;
  const clearCookieOptions = `Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
  async function session(req, res, next) {
    try {
      const token = cookies(req)[cookieName];
      req.adminSession = await authService.resolveSession(token);
      req.sessionToken = token;
      next();
    } catch (error) { next(error); }
  }
  function requireSession(req, res, next) {
    if (!req.adminSession) return res.status(401).json({ error: 'Authentication required' });
    next();
  }
  function requireAdmin(req, res, next) {
    if (!req.adminSession) return res.status(401).json({ error: 'Authentication required' });
    if (req.adminSession.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
    next();
  }
  function csrf(req, res, next) {
    const supplied = String(req.get('x-csrf-token') || '');
    const expected = String(req.adminSession && req.adminSession.csrfToken || '');
    if (!supplied || !expected || supplied.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      return res.status(403).json({ error: 'Valid CSRF token required' });
    }
    next();
  }
  return { cookieName, cookieOptions, clearCookieOptions, session, requireSession, requireAdmin, csrf };
}

export default { createApiAuth };
