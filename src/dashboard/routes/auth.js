import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  parseCookies,
  safeEqualStrings,
  verifyPassword,
} from '../../utils/crypto.js';

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

export function createAuthRouter({ repos, authConfig, logger }) {
  const router = Router();
  const passwordHash = authConfig.hasPassword ? hashPassword(authConfig.password) : null;

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 12,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' },
  });

  function setSessionCookie(res, token, maxAgeSeconds) {
    res.cookie(authConfig.cookieName, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: Boolean(authConfig.cookieSecure),
      path: '/',
      maxAge: maxAgeSeconds * 1000,
    });
  }

  function clearSessionCookie(res) {
    res.clearCookie(authConfig.cookieName, {
      httpOnly: true,
      sameSite: 'strict',
      secure: Boolean(authConfig.cookieSecure),
      path: '/',
    });
  }

  router.post('/login', loginLimiter, (req, res) => {
    if (!passwordHash) {
      return res.status(503).json({
        error: 'DASHBOARD_PASSWORD belum diatur di file .env. Atur password terlebih dahulu lalu restart server.',
      });
    }

    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Username dan password wajib diisi.' });
    }

    const { username, password } = parsed.data;
    const validUser = safeEqualStrings(username.trim(), authConfig.username);
    const validPass = verifyPassword(password, passwordHash);

    if (!validUser || !validPass) {
      logger?.warn('auth', `Percobaan login dashboard gagal dari IP ${req.ip}.`);
      return res.status(401).json({ error: 'Username atau password salah.' });
    }

    repos.sessions.pruneExpired();

    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const ttlSeconds = (authConfig.sessionTtlHours || 24) * 3600;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

    repos.sessions.create({
      tokenHash,
      username: authConfig.username,
      ip: req.ip || null,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
      expiresAt,
    });

    setSessionCookie(res, token, ttlSeconds);
    logger?.info('auth', `Owner login ke dashboard (${authConfig.username}).`);

    return res.json({
      authenticated: true,
      username: authConfig.username,
      expiresAt,
    });
  });

  router.post('/logout', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[authConfig.cookieName];
    if (token) {
      repos.sessions.delete(hashSessionToken(token));
    }
    clearSessionCookie(res);
    return res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[authConfig.cookieName];
    if (!token) {
      return res.status(401).json({ authenticated: false });
    }
    const session = repos.sessions.findValid(hashSessionToken(token));
    if (!session) {
      clearSessionCookie(res);
      return res.status(401).json({ authenticated: false });
    }
    return res.json({
      authenticated: true,
      username: session.username,
      expiresAt: session.expires_at,
    });
  });

  return router;
}
