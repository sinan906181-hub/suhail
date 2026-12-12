import cookieParser from 'cookie-parser';
import express from 'express';
import { csrfCookieGuard, isTrustedRequestOrigin } from './auth.ts';
import { cleanupExpiredSessions, getDbHealth } from './db.ts';
import { createApiRouter } from './routes.ts';

let initializedCleanup = false;

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', true);

  if (!initializedCleanup) {
    initializedCleanup = true;
    cleanupExpiredSessions();
  }

  // Security headers compatible with AI Studio iframe and Vercel hosting
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Strict credentialed CORS & preflight handling for explicitly trusted origins only
  app.use('/api', (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const trusted = origin ? isTrustedRequestOrigin(origin, hostHeader) : false;

    if (origin && trusted) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      res.status(trusted || !origin ? 204 : 403).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '4mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    try {
      res.json({ ok: true, db: getDbHealth(), timestamp: Date.now() });
    } catch (err) {
      console.error('Health check failed:', err);
      res.status(503).json({ ok: false, error: 'Database connection unavailable.', timestamp: Date.now() });
    }
  });

  app.use('/api', csrfCookieGuard);
  app.use('/api', createApiRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled request error:', req.method, req.originalUrl, err);
    if (res.headersSent) return;
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      res.status(500).json({ error: 'Server error while processing request.' });
      return;
    }
    res.status(500).send('Internal Server Error');
  });

  return app;
}
