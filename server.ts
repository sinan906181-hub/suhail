import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createApiApp } from './server/app.ts';
import { cleanupExpiredSessions } from './server/db.ts';
import { setupRealtimeServer } from './server/realtime.ts';

async function startServer(): Promise<void> {
  const app = createApiApp();

  // Clean expired sessions every 30 minutes
  setInterval(cleanupExpiredSessions, 30 * 60 * 1000).unref();

  const server = http.createServer(app);
  setupRealtimeServer(server);

  const distPath = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const runningUnderTsx = process.argv.some((arg) => arg.includes('tsx')) || process.env.npm_lifecycle_event === 'dev';
  const isProd = process.env.NODE_ENV === 'production' || (!runningUnderTsx && fs.existsSync(distIndexPath));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    if (!fs.existsSync(distIndexPath)) {
      console.warn('[MAGIC CHAT] dist/index.html was not found. Run "npm run build" before starting in production.');
    }
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found.' });
        return;
      }
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).send('Frontend build not found. Run "npm run build" before starting the server.');
        return;
      }
      res.sendFile(distIndexPath);
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MAGIC CHAT server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
