import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';
import { generateToken, hashToken, safeCompareStrings, verifyPassword } from './security.ts';
import type { AuthUser, StudentStatus, UserRole } from '../src/types.ts';

export const COOKIE_NAME = 'mc_session';
const DEFAULT_ADMIN_EMAIL = 'admin@gmail.com';
const SESSION_TTL_SHORT_MS = 12 * 60 * 60 * 1000;
const SESSION_TTL_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

let fallbackSessionSecret: Buffer | null = null;

function getSessionSigningKey(): Buffer {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length > 0) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  if (!fallbackSessionSecret) {
    fallbackSessionSecret = crypto.randomBytes(32);
  }
  return fallbackSessionSecret;
}

export interface AuthenticatedContext {
  user: AuthUser;
  tokenHash: string;
  usingCookieAuth: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authContext?: AuthenticatedContext;
    }
  }
}

export function getConfiguredAdminEmail(): string {
  const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  return envEmail || DEFAULT_ADMIN_EMAIL;
}

export function getEnvAdminPassword(): string {
  const raw = (process.env.ADMIN_PASSWORD || '').trim();
  if (!raw || raw === 'MY_ADMIN_PASSWORD') return '';
  return raw;
}

export function isAdminConfigured(): boolean {
  if (getEnvAdminPassword().length > 0) return true;
  const row = db.prepare('SELECT id FROM admins LIMIT 1').get();
  return Boolean(row);
}

export function verifyAdminCredentials(
  email: string,
  password: string
): { ok: boolean; adminId: string; name: string; email: string; avatarUrl: string | null } {
  const expectedEmail = getConfiguredAdminEmail();
  const normalizedEmail = email.trim().toLowerCase();
  const envPassword = getEnvAdminPassword();

  const existingAdmin = db
    .prepare('SELECT id, email, name, password_hash, avatar_url FROM admins WHERE lower(email) = ?')
    .get(expectedEmail) as
    | { id: string; email: string; name: string; password_hash: string; avatar_url: string | null }
    | undefined;

  if (envPassword.length > 0) {
    const emailMatches = safeCompareStrings(normalizedEmail, expectedEmail);
    const passwordMatches = safeCompareStrings(password, envPassword);
    if (emailMatches && passwordMatches) {
      return {
        ok: true,
        adminId: existingAdmin?.id || 'admin_root',
        name: existingAdmin?.name || 'Classroom Administrator',
        email: expectedEmail,
        avatarUrl: existingAdmin?.avatar_url || null,
      };
    }
    return { ok: false, adminId: '', name: '', email: expectedEmail, avatarUrl: null };
  }

  if (!existingAdmin) {
    return { ok: false, adminId: '', name: '', email: expectedEmail, avatarUrl: null };
  }

  const emailMatches = safeCompareStrings(normalizedEmail, existingAdmin.email.toLowerCase());
  const passwordMatches = verifyPassword(password, existingAdmin.password_hash);
  if (emailMatches && passwordMatches) {
    return {
      ok: true,
      adminId: existingAdmin.id,
      name: existingAdmin.name,
      email: existingAdmin.email,
      avatarUrl: existingAdmin.avatar_url,
    };
  }

  return { ok: false, adminId: '', name: '', email: expectedEmail, avatarUrl: null };
}

interface SignedSessionPayload {
  jti: string;
  uid: string;
  role: UserRole;
  iat: number;
  exp: number;
}

function signSessionPayload(payload: SignedSessionPayload): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');
  return `mc1.${payloadB64}.${sigB64}`;
}

function parseAndVerifySignedToken(token: string): SignedSessionPayload | null {
  if (!token.startsWith('mc1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<SignedSessionPayload>;
    if (
      typeof parsed.uid !== 'string' ||
      (parsed.role !== 'admin' && parsed.role !== 'student') ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now()) {
      return null;
    }
    return {
      jti: typeof parsed.jti === 'string' ? parsed.jti : '',
      uid: parsed.uid,
      role: parsed.role,
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function createSession(params: {
  userId: string;
  role: UserRole;
  rememberMe: boolean;
}): { token: string; expiresAt: number } {
  const now = Date.now();
  const ttl = params.rememberMe ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_SHORT_MS;
  const expiresAt = now + ttl;
  const token = signSessionPayload({
    jti: generateToken().slice(0, 24),
    uid: params.userId,
    role: params.role,
    iat: now,
    exp: expiresAt,
  });
  const tokenHash = hashToken(token);

  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, role, remember_me, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(tokenHash, params.userId, params.role, params.rememberMe ? 1 : 0, expiresAt, now);

  return { token, expiresAt };
}

export function revokeSessionToken(rawToken: string): void {
  const tokenHash = hashToken(rawToken);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  const signed = parseAndVerifySignedToken(rawToken);
  const expiresAt = signed ? signed.exp : Date.now() + SESSION_TTL_REMEMBER_MS;
  db.prepare(`
    INSERT OR REPLACE INTO revoked_sessions (token_hash, expires_at)
    VALUES (?, ?)
  `).run(tokenHash, expiresAt);
}

export function verifySessionToken(rawToken: string): {
  tokenHash: string;
  userId: string;
  role: UserRole;
  issuedAt: number;
  expiresAt: number;
} | null {
  const tokenHash = hashToken(rawToken);
  const revoked = db.prepare('SELECT token_hash FROM revoked_sessions WHERE token_hash = ?').get(tokenHash);
  if (revoked) {
    return null;
  }

  const session = db
    .prepare('SELECT token_hash, user_id, role, expires_at, created_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as
    | { token_hash: string; user_id: string; role: UserRole; expires_at: number; created_at: number }
    | undefined;

  if (session) {
    if (session.expires_at <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return {
      tokenHash,
      userId: session.user_id,
      role: session.role,
      issuedAt: Number(session.created_at),
      expiresAt: Number(session.expires_at),
    };
  }

  const signed = parseAndVerifySignedToken(rawToken);
  if (!signed) {
    return null;
  }

  return {
    tokenHash,
    userId: signed.uid,
    role: signed.role,
    issuedAt: signed.iat,
    expiresAt: signed.exp,
  };
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === 'https') return true;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  return origin.startsWith('https://');
}

export function setSessionCookie(
  res: Response,
  req: Request,
  token: string,
  rememberMe: boolean
): void {
  const isHttps = isHttpsRequest(req);
  const parts = [`${COOKIE_NAME}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly'];

  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  if (rememberMe) {
    parts.push(`Max-Age=${Math.floor(SESSION_TTL_REMEMBER_MS / 1000)}`);
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, req: Request): void {
  const isHttps = isHttpsRequest(req);
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractAuthToken(req: Request): { token: string | null; usingCookieAuth: boolean } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, usingCookieAuth: false };
  }

  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return { token: cookieToken.trim(), usingCookieAuth: true };
  }

  return { token: null, usingCookieAuth: false };
}

export function isTrustedRequestOrigin(originHeader: string, hostHeader?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const normalizedHost = String(hostHeader || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (normalizedHost && parsed.host.toLowerCase() === normalizedHost) {
    return true;
  }

  const configuredOrigins: string[] = [];
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    configuredOrigins.push(process.env.APP_URL);
  }
  if (process.env.FRONTEND_URL) {
    configuredOrigins.push(process.env.FRONTEND_URL);
  }
  if (process.env.CORS_ORIGINS) {
    for (const entry of process.env.CORS_ORIGINS.split(',')) {
      if (entry.trim()) configuredOrigins.push(entry.trim());
    }
  }
  for (const allowed of configuredOrigins) {
    try {
      if (new URL(allowed).origin === parsed.origin) {
        return true;
      }
    } catch {
      // Ignore malformed entry
    }
  }

  const isDevRuntime =
    process.env.NODE_ENV !== 'production' &&
    (process.env.npm_lifecycle_event === 'dev' || process.argv.some((arg) => arg.includes('tsx')));
  if (isDevRuntime && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
    return true;
  }

  return false;
}

export function csrfCookieGuard(req: Request, res: Response, next: NextFunction): void {
  const mutating = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE';
  if (!mutating) {
    next();
    return;
  }

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';

  if (origin) {
    if (!isTrustedRequestOrigin(origin, host)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
  } else if (referer) {
    if (!isTrustedRequestOrigin(referer, host)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
  }

  if (
    req.path === '/auth/login' ||
    req.path === '/auth/admin/login' ||
    req.path === '/auth/admin/bootstrap' ||
    req.path === '/auth/register-request' ||
    req.path === '/auth/logout'
  ) {
    next();
    return;
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    next();
    return;
  }

  const hasCookie = Boolean(req.cookies?.[COOKIE_NAME]);
  if (!hasCookie) {
    next();
    return;
  }

  // Cookie-authenticated browser mutations without Origin/Referer must carry the custom same-site header
  if (origin || referer || req.headers['x-requested-with'] === 'MagicChat') {
    next();
    return;
  }

  res.status(403).json({ error: 'Invalid request origin.' });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const { token, usingCookieAuth } = extractAuthToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
    return;
  }

  const tokenHash = session.tokenHash;

  if (session.role === 'admin') {
    const adminRow = db
      .prepare('SELECT id, email, name, avatar_url, password_changed_at FROM admins WHERE id = ?')
      .get(session.userId) as
      | { id: string; email: string; name: string; avatar_url: string | null; password_changed_at: number | null }
      | undefined;

    if (adminRow && Number(adminRow.password_changed_at || 0) > session.issuedAt) {
      res.status(401).json({ error: 'Session expired. Please log in again.' });
      return;
    }

    const email = adminRow?.email || getConfiguredAdminEmail();
    req.authContext = {
      tokenHash,
      usingCookieAuth,
      user: {
        id: adminRow?.id || session.userId,
        role: 'admin',
        name: adminRow?.name || 'Classroom Administrator',
        email,
        avatarUrl: adminRow?.avatar_url || null,
        passwordManagedByEnv: getEnvAdminPassword().length > 0,
      },
    };
    next();
    return;
  }

  const student = db
    .prepare(`
      SELECT id, name, username, admission_number, avatar_url, bio, status, can_message, in_class_group, must_change_password, last_seen_at, password_changed_at
      FROM students WHERE id = ?
    `)
    .get(session.userId) as
    | {
        id: string;
        name: string;
        username: string;
        admission_number: string;
        avatar_url: string | null;
        bio: string;
        status: StudentStatus;
        can_message: number;
        in_class_group: number;
        must_change_password: number;
        last_seen_at: number | null;
        password_changed_at: number | null;
      }
    | undefined;

  if (!student) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(session.userId);
    clearSessionCookie(res, req);
    res.status(401).json({ error: 'Account not found.' });
    return;
  }

  if (Number(student.password_changed_at || 0) > session.issuedAt) {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
    return;
  }

  if (student.status === 'disabled' || student.status === 'pending') {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(student.id);
    clearSessionCookie(res, req);
    res.status(403).json({
      error: student.status === 'disabled'
        ? 'Your account has been disabled.'
        : 'Your account is pending administrator approval.',
      code: student.status === 'disabled' ? 'ACCOUNT_DISABLED' : 'ACCOUNT_PENDING',
    });
    return;
  }

  const effectiveCanMessage = student.status === 'active' && Boolean(student.can_message);

  req.authContext = {
    tokenHash,
    usingCookieAuth,
    user: {
      id: student.id,
      role: 'student',
      name: student.name,
      username: student.username,
      admissionNumber: student.admission_number,
      avatarUrl: student.avatar_url,
      bio: student.bio,
      status: student.status,
      canMessage: effectiveCanMessage,
      inClassGroup: Boolean(student.in_class_group),
      mustChangePassword: Boolean(student.must_change_password),
      lastSeenAt: student.last_seen_at,
    },
  };
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.authContext || req.authContext.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  next();
}

export function requireStudent(req: Request, res: Response, next: NextFunction): void {
  if (!req.authContext || req.authContext.user.role !== 'student') {
    res.status(403).json({ error: 'Student access required.' });
    return;
  }
  if (req.authContext.user.mustChangePassword) {
    res.status(403).json({
      error: 'Please change your temporary password before continuing.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }
  next();
}
