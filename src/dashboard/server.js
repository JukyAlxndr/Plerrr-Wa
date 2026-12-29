import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createAuthMiddleware } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createApiRouter } from './routes/api.js';

export function createDashboardApp({
  rootDir,
  authConfig,
  repos,
  exclusionManager,
  takeoverManager,
  aiEngine,
  whatsapp,
  logger,
  emitEvent,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  // Security headers with CSP allowing local assets + QR code PNG data URLs
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );

  app.use(express.json({ limit: '512kb' }));

  // General API rate limiter (SSE stream exempted so reconnects stay smooth)
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 240,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => req.path === '/events',
    message: { error: 'Terlalu banyak permintaan API. Tunggu sebentar lalu coba lagi.' },
  });

  const { requireAuth } = createAuthMiddleware({
    repos,
    cookieName: authConfig.cookieName,
  });

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'Juky AI Personal Assistant' });
  });

  app.use('/api/auth', createAuthRouter({ repos, authConfig, logger }));
  app.use(
    '/api',
    apiLimiter,
    requireAuth,
    createApiRouter({
      repos,
      exclusionManager,
      takeoverManager,
      aiEngine,
      whatsapp,
      logger,
      emitEvent,
    }),
  );

  const publicDir = path.join(rootDir, 'public');
  app.use(express.static(publicDir, { index: 'index.html', maxAge: '1h' }));

  // Express 5 compatible fallback for SPA routes (never catches /api/*)
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
    }
    if (req.method === 'GET' && !req.path.includes('.')) {
      return res.sendFile(path.join(publicDir, 'index.html'));
    }
    return next();
  });

  // Centralized error handler (Express 5 safe)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const status = Number.isInteger(err?.statusCode) ? err.statusCode : (err?.type === 'entity.parse.failed' ? 400 : 500);
    const message =
      status >= 500
        ? 'Terjadi kesalahan internal pada server.'
        : (err?.message || 'Permintaan tidak valid.');

    if (status >= 500) {
      logger?.error('dashboard', `Error server (${req.method} ${req.originalUrl}): ${err?.message || err}`);
    }

    if (res.headersSent) return;
    res.status(status).json({ error: message });
  });

  return app;
}
