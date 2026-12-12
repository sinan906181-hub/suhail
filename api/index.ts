import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server/app.ts';

const app = createApiApp();

function restoreApiUrl(req: IncomingMessage): void {
  const rawUrl = req.url || '/api';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, `http://${host}`);
  } catch {
    return;
  }

  const rewrittenPath = parsed.searchParams.get('__mc_path');
  if (rewrittenPath !== null) {
    parsed.searchParams.delete('__mc_path');
    const cleanSubPath = rewrittenPath.replace(/^\/+/, '');
    const qs = parsed.searchParams.toString();
    req.url = cleanSubPath ? `/api/${cleanSubPath}${qs ? `?${qs}` : ''}` : `/api${qs ? `?${qs}` : ''}`;
    return;
  }

  if (!parsed.pathname.startsWith('/api')) {
    const qs = parsed.searchParams.toString();
    req.url = `/api${parsed.pathname.startsWith('/') ? '' : '/'}${parsed.pathname}${qs ? `?${qs}` : ''}`;
  }
}

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  restoreApiUrl(req);
  app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
