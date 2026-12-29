import { hashSessionToken, parseCookies } from '../../utils/crypto.js';

/**
 * Verifies the dashboard session cookie against SQLite sessions table.
 * Also applies basic Origin check on mutating requests against CSRF.
 */
export function createAuthMiddleware({ repos, cookieName }) {
  function requireAuth(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cookieName];

    if (!token) {
      return res.status(401).json({ error: 'Autentikasi diperlukan. Silakan login terlebih dahulu.' });
    }

    const tokenHash = hashSessionToken(token);
    const session = repos.sessions.findValid(tokenHash);
    if (!session) {
      return res.status(401).json({ error: 'Sesi sudah berakhir. Silakan login ulang.' });
    }

    // Basic Origin verification for mutating endpoints
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin) {
        try {
          const originHost = new URL(origin).host;
          const reqHost = req.headers.host;
          if (reqHost && originHost !== reqHost) {
            return res.status(403).json({ error: 'Origin permintaan tidak diizinkan.' });
          }
        } catch {
          return res.status(403).json({ error: 'Header Origin tidak valid.' });
        }
      }
    }

    req.session = session;
    req.sessionTokenHash = tokenHash;
    next();
  }

  return { requireAuth };
}
