import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { isTrustedRequestOrigin, verifySessionToken } from './auth.ts';
import { CLASS_GROUP_ID, db, getAppSettings } from './db.ts';
import type { UserRole } from '../src/types.ts';

interface SocketMeta {
  userId: string;
  role: UserRole;
  authenticated: boolean;
}

const userSockets = new Map<string, Set<WebSocket>>();
const socketMeta = new Map<WebSocket, SocketMeta>();

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function verifyTokenForSocket(token: string | null): { userId: string; role: UserRole } | null {
  if (!token) return null;
  const session = verifySessionToken(token);
  if (!session) return null;

  if (session.role === 'student') {
    const student = db
      .prepare('SELECT status, password_changed_at FROM students WHERE id = ?')
      .get(session.userId) as { status: string; password_changed_at: number | null } | undefined;
    if (!student || (student.status !== 'active' && student.status !== 'restricted')) {
      return null;
    }
    if (Number(student.password_changed_at || 0) > session.issuedAt) {
      return null;
    }
  } else {
    const admin = db
      .prepare('SELECT password_changed_at FROM admins WHERE id = ?')
      .get(session.userId) as { password_changed_at: number | null } | undefined;
    if (admin && Number(admin.password_changed_at || 0) > session.issuedAt) {
      return null;
    }
  }

  return { userId: session.userId, role: session.role };
}

export function isUserOnline(userId: string): boolean {
  const set = userSockets.get(userId);
  if (!set) return false;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

export function getOnlineStudentIds(): string[] {
  const online: string[] = [];
  for (const [userId, sockets] of userSockets.entries()) {
    if (!userId.startsWith('stu_')) continue;
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) {
        online.push(userId);
        break;
      }
    }
  }
  return online;
}

export function sendToUser(userId: string, payload: unknown): void {
  const set = userSockets.get(userId);
  if (!set) return;
  const encoded = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(encoded);
    }
  }
}

export function broadcastToAllStudents(payload: unknown): void {
  const encoded = JSON.stringify(payload);
  for (const [ws, meta] of socketMeta.entries()) {
    if (meta.authenticated && meta.role === 'student' && ws.readyState === WebSocket.OPEN) {
      ws.send(encoded);
    }
  }
}

export function broadcastToClassGroup(payload: unknown): void {
  const allowedIds = new Set(
    (
      db
        .prepare("SELECT id FROM students WHERE status IN ('active', 'restricted') AND in_class_group = 1")
        .all() as { id: string }[]
    ).map((r) => r.id)
  );
  const encoded = JSON.stringify(payload);
  for (const [ws, meta] of socketMeta.entries()) {
    if (
      meta.authenticated &&
      ws.readyState === WebSocket.OPEN &&
      (meta.role === 'admin' || allowedIds.has(meta.userId))
    ) {
      ws.send(encoded);
    }
  }
}

export function broadcastToAll(payload: unknown): void {
  const encoded = JSON.stringify(payload);
  for (const [ws, meta] of socketMeta.entries()) {
    if (meta.authenticated && ws.readyState === WebSocket.OPEN) {
      ws.send(encoded);
    }
  }
}

export function disconnectUser(userId: string, message: string, code = 'SESSION_REVOKED'): void {
  const set = userSockets.get(userId);
  if (!set) return;
  const payload = JSON.stringify({
    type: 'account:status',
    status: 'disabled',
    code,
    message,
  });
  for (const ws of [...set]) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      ws.close(4003, code);
    }
  }
}

function attachSocket(ws: WebSocket, auth: { userId: string; role: UserRole }): void {
  const wasOnline = isUserOnline(auth.userId);
  socketMeta.set(ws, { userId: auth.userId, role: auth.role, authenticated: true });

  let set = userSockets.get(auth.userId);
  if (!set) {
    set = new Set();
    userSockets.set(auth.userId, set);
  }
  set.add(ws);

  if (auth.role === 'student' && !wasOnline) {
    const now = Date.now();
    db.prepare('UPDATE students SET last_seen_at = ? WHERE id = ?').run(now, auth.userId);
  }

  ws.send(
    JSON.stringify({
      type: 'auth:ok',
      userId: auth.userId,
      role: auth.role,
      onlineUserIds: getOnlineStudentIds(),
    })
  );

  if (auth.role === 'student' && !wasOnline) {
    broadcastToAll({
      type: 'presence:update',
      userId: auth.userId,
      online: true,
      lastSeenAt: Date.now(),
    });
  }
}

function detachSocket(ws: WebSocket): void {
  const meta = socketMeta.get(ws);
  socketMeta.delete(ws);
  if (!meta || !meta.authenticated) return;

  const set = userSockets.get(meta.userId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) {
      userSockets.delete(meta.userId);
    }
  }

  if (meta.role === 'student' && !isUserOnline(meta.userId)) {
    const now = Date.now();
    db.prepare('UPDATE students SET last_seen_at = ? WHERE id = ?').run(now, meta.userId);
    broadcastToAll({
      type: 'presence:update',
      userId: meta.userId,
      online: false,
      lastSeenAt: now,
    });
  }
}

export function setupRealtimeServer(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request: IncomingMessage, socket, head) => {
    const hostHeader = String(request.headers['x-forwarded-host'] || request.headers.host || 'localhost');
    const url = new URL(request.url || '/', `http://${hostHeader.split(',')[0].trim()}`);
    if (url.pathname !== '/ws') {
      return;
    }
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
    if (origin && !isTrustedRequestOrigin(origin, hostHeader)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
    const cookies = parseCookieHeader(request.headers.cookie);
    const cookieToken = cookies['mc_session'] || null;
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const queryToken = url.searchParams.get('token');

    const initialAuth = verifyTokenForSocket(queryToken || cookieToken);
    if (initialAuth) {
      attachSocket(ws, initialAuth);
    } else {
      socketMeta.set(ws, { userId: '', role: 'student', authenticated: false });
    }

    const authTimeout = setTimeout(() => {
      const meta = socketMeta.get(ws);
      if (!meta || !meta.authenticated) {
        ws.close(4001, 'AUTH_TIMEOUT');
      }
    }, 6000);

    ws.on('message', (raw) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const meta = socketMeta.get(ws);
      if (!meta) return;

      if (data.type === 'auth' && !meta.authenticated) {
        const token = typeof data.token === 'string' ? data.token : null;
        const auth = verifyTokenForSocket(token);
        if (!auth) {
          ws.close(4001, 'INVALID_TOKEN');
          return;
        }
        clearTimeout(authTimeout);
        attachSocket(ws, auth);
        return;
      }

      if (!meta.authenticated) return;

      if (data.type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
        return;
      }

      if ((data.type === 'typing:start' || data.type === 'typing:stop') && meta.role === 'student') {
        const settings = getAppSettings();
        if (!settings.allowTypingIndicator || !settings.allowMessaging) return;

        const sender = db
          .prepare('SELECT id, name, status, can_message, in_class_group FROM students WHERE id = ?')
          .get(meta.userId) as
          | { id: string; name: string; status: string; can_message: number; in_class_group: number }
          | undefined;
        if (!sender || sender.status !== 'active' || !sender.can_message) return;

        const peerId = typeof data.peerId === 'string' ? data.peerId : '';
        const conversationId = typeof data.conversationId === 'string' ? data.conversationId : '';
        if (!conversationId) return;

        if (conversationId === CLASS_GROUP_ID) {
          if (!settings.allowGroupMessaging || !sender.in_class_group) return;
          broadcastToClassGroup({
            type: 'typing:update',
            conversationId: CLASS_GROUP_ID,
            userId: sender.id,
            userName: sender.name,
            typing: data.type === 'typing:start',
          });
          return;
        }

        if (!peerId || !settings.allowPrivateMessaging) return;
        const peer = db
          .prepare('SELECT id, status FROM students WHERE id = ?')
          .get(peerId) as { id: string; status: string } | undefined;
        if (!peer || (peer.status !== 'active' && peer.status !== 'restricted')) return;

        sendToUser(peerId, {
          type: 'typing:update',
          conversationId,
          userId: sender.id,
          userName: sender.name,
          typing: data.type === 'typing:start',
        });
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      detachSocket(ws);
    });

    ws.on('error', () => {
      clearTimeout(authTimeout);
      detachSocket(ws);
    });
  });

  return wss;
}
