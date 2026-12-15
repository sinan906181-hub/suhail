import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Request, Response } from 'express';
import {
  clearSessionCookie,
  createSession,
  getConfiguredAdminEmail,
  getEnvAdminPassword,
  isAdminConfigured,
  requireAdmin,
  requireAuth,
  requireStudent,
  revokeSessionToken,
  setSessionCookie,
  verifyAdminCredentials,
} from './auth.ts';
import { CLASS_GROUP_ID, UPLOADS_DIR, db, getAppSettings, makeConversationId, recordAuditLog } from './db.ts';
import {
  broadcastToAll,
  broadcastToClassGroup,
  disconnectUser,
  getOnlineStudentIds,
  isUserOnline,
  sendToUser,
} from './realtime.ts';
import {
  generateId,
  getExtensionForMimeType,
  hashPassword,
  hashToken,
  isValidAdmissionNumber,
  isValidHexColor,
  isValidName,
  isValidPassword,
  isValidUsername,
  sanitizeSafeImageUrl,
  validateAttachmentPayload,
  verifyPassword,
  type ValidatedAttachment,
} from './security.ts';
import type {
  AdminConversationItem,
  AdminDashboardStats,
  AdminMessageRecord,
  AdminStudentRecord,
  AnnouncementRecord,
  AuditLogRecord,
  ClassGroupSummary,
  ConversationSummary,
  DailyMessageStat,
  MessageReaction,
  MessageRecord,
  StudentPublic,
  StudentStatus,
  UserRole,
} from '../src/types.ts';

function parseReactions(raw: unknown): MessageReaction[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const obj = JSON.parse(raw) as Record<string, string[]>;
    return Object.entries(obj)
      .filter(([, users]) => Array.isArray(users) && users.length > 0)
      .map(([emoji, userIds]) => ({ emoji, userIds }));
  } catch {
    return [];
  }
}

function toStudentPublic(row: Record<string, unknown>, onlineIds: Set<string>): StudentPublic {
  const id = String(row.id);
  const status = String(row.status) as StudentStatus;
  return {
    id,
    name: String(row.name),
    username: String(row.username),
    admissionNumber: String(row.admission_number),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    bio: row.bio ? String(row.bio) : '',
    status,
    canMessage: status === 'active' && Boolean(row.can_message),
    inClassGroup: Boolean(row.in_class_group),
    online: (status === 'active' || status === 'restricted') && onlineIds.has(id),
    lastSeenAt: row.last_seen_at ? Number(row.last_seen_at) : null,
    lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
  };
}

function toAdminStudent(row: Record<string, unknown>, onlineIds: Set<string>): AdminStudentRecord {
  return {
    ...toStudentPublic(row, onlineIds),
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toAnnouncementRecord(row: Record<string, unknown>): AnnouncementRecord {
  let targetStudentIds: string[] = [];
  try {
    const parsed = JSON.parse(String(row.target_student_ids_json || '[]'));
    if (Array.isArray(parsed)) targetStudentIds = parsed.map(String);
  } catch {
    targetStudentIds = [];
  }
  return {
    id: String(row.id),
    title: String(row.title),
    content: String(row.content),
    targetScope: String(row.target_scope) === 'selected' ? 'selected' : 'all',
    targetStudentIds,
    isPinned: Boolean(row.is_pinned),
    createdBy: String(row.created_by),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function refreshConversationPreview(conversationId: string): void {
  const latest = db
    .prepare(`
      SELECT id, content, attachment_name, sender_id, created_at
      FROM messages
      WHERE conversation_id = ? AND is_deleted = 0
      ORDER BY created_at DESC
      LIMIT 1
    `)
    .get(conversationId) as
    | {
        id: string;
        content: string;
        attachment_name: string | null;
        sender_id: string;
        created_at: number;
      }
    | undefined;

  if (!latest) {
    db.prepare(`
      UPDATE conversations
      SET last_message_id = NULL, last_message_preview = NULL, last_message_at = NULL, last_message_sender_id = NULL
      WHERE id = ?
    `).run(conversationId);
    return;
  }

  const preview = latest.content
    ? latest.content.slice(0, 90)
    : latest.attachment_name
      ? `Attachment: ${latest.attachment_name}`
      : '';

  db.prepare(`
    UPDATE conversations
    SET last_message_id = ?, last_message_preview = ?, last_message_at = ?, last_message_sender_id = ?
    WHERE id = ?
  `).run(latest.id, preview, latest.created_at, latest.sender_id, conversationId);
}

function saveAttachmentToDisk(messageId: string, att: ValidatedAttachment): string {
  const ext = getExtensionForMimeType(att.type);
  const fileKey = `${messageId}_${crypto.randomBytes(6).toString('hex')}${ext}`;
  const targetPath = path.join(UPLOADS_DIR, fileKey);
  fs.writeFileSync(targetPath, att.buffer);
  return `file:${fileKey}`;
}

function deleteStoredAttachment(rawData: unknown): void {
  if (typeof rawData !== 'string' || !rawData.startsWith('file:')) return;
  const fileKey = path.basename(rawData.slice(5));
  if (!fileKey) return;
  const targetPath = path.join(UPLOADS_DIR, fileKey);
  try {
    fs.rmSync(targetPath, { force: true });
  } catch {
    // Ignore missing/unlinked file
  }
}

function resolveAttachmentUrl(messageId: string, rawData: unknown, scope: 'student' | 'admin'): string {
  const raw = String(rawData || '');
  if (raw.startsWith('file:')) {
    return `/api/${scope}/attachments/${messageId}`;
  }
  return raw;
}

function readStoredAttachmentBuffer(rawData: unknown): Buffer | null {
  if (typeof rawData !== 'string' || !rawData) return null;
  if (rawData.startsWith('file:')) {
    const fileKey = path.basename(rawData.slice(5));
    if (!fileKey) return null;
    const targetPath = path.join(UPLOADS_DIR, fileKey);
    if (!fs.existsSync(targetPath)) return null;
    return fs.readFileSync(targetPath);
  }
  const match = /^data:[^;]+;base64,([A-Za-z0-9+/=]+)$/i.exec(rawData);
  if (!match) return null;
  return Buffer.from(match[1], 'base64');
}

function sendAttachmentResponse(
  res: Response,
  req: Request,
  row: { attachment_name: unknown; attachment_type: unknown; attachment_data: unknown }
): void {
  const buffer = readStoredAttachmentBuffer(row.attachment_data);
  if (!buffer) {
    res.status(404).json({ error: 'Attachment file was not found on the server.' });
    return;
  }

  const mimeType = String(row.attachment_type || 'application/octet-stream').toLowerCase();
  const rawName = String(row.attachment_name || 'attachment').replace(/["\r\n]/g, '_');
  const allowInline = req.query.inline === '1' && mimeType.startsWith('image/');
  const disposition = allowInline ? 'inline' : 'attachment';

  res.setHeader('Content-Type', mimeType === 'text/plain' ? 'text/plain; charset=utf-8' : mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${rawName}"; filename*=UTF-8''${encodeURIComponent(rawName)}`
  );
  res.send(buffer);
}

function mapMessageRow(row: Record<string, unknown>, scope: 'student' | 'admin' = 'student'): MessageRecord {
  const id = String(row.id);
  const senderRole = (row.sender_role ? String(row.sender_role) : 'student') as UserRole;
  const senderName =
    senderRole === 'admin'
      ? String(row.admin_sender_name || 'Classroom Administrator')
      : String(row.sender_name || 'Classmate');
  const senderAvatar =
    senderRole === 'admin'
      ? (row.admin_sender_avatar ? String(row.admin_sender_avatar) : null)
      : (row.sender_avatar ? String(row.sender_avatar) : null);

  return {
    id,
    conversationId: String(row.conversation_id),
    senderId: String(row.sender_id),
    senderRole,
    receiverId: String(row.receiver_id),
    senderName,
    senderAvatarUrl: senderAvatar,
    content: String(row.content),
    replyToId: row.reply_to_id ? String(row.reply_to_id) : null,
    replyTo: row.r_id
      ? {
          id: String(row.r_id),
          senderId: String(row.r_sender_id),
          senderName:
            String(row.r_sender_role || 'student') === 'admin'
              ? 'Classroom Administrator'
              : String(row.r_sender_name || 'Classmate'),
          content: Boolean(row.r_deleted) ? '' : String(row.r_content || ''),
          isDeleted: Boolean(row.r_deleted),
        }
      : null,
    attachment: row.attachment_data
      ? {
          name: String(row.attachment_name || 'file'),
          type: String(row.attachment_type || 'application/octet-stream'),
          data: resolveAttachmentUrl(id, row.attachment_data, scope),
        }
      : null,
    reactions: parseReactions(row.reactions_json),
    isPinned: Boolean(row.is_pinned),
    editedAt: row.edited_at ? Number(row.edited_at) : null,
    status: String(row.status) as 'sent' | 'delivered' | 'read',
    readAt: row.read_at ? Number(row.read_at) : null,
    createdAt: Number(row.created_at),
  };
}

function escapeCsvCell(value: string): string {
  let safe = value;
  if (/^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  return `"${safe.replace(/"/g, '""')}"`;
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 50,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => req.ip || req.socket?.remoteAddress || 'global',
    message: { error: 'Too many login attempts. Please wait a few minutes and try again.' },
  });

  const messageLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => req.ip || req.socket?.remoteAddress || 'global',
    message: { error: 'You are sending messages too quickly. Please slow down.' },
  });

  // ── Public settings ──────────────────────────────────────────────
  router.get('/public/settings', (_req: Request, res: Response) => {
    res.json({ settings: getAppSettings() });
  });

  // ── Admin auth status & one-time bootstrap ───────────────────────
  router.get('/auth/admin/status', (_req: Request, res: Response) => {
    res.json({
      configured: isAdminConfigured(),
      email: getConfiguredAdminEmail(),
      envManaged: getEnvAdminPassword().length > 0,
    });
  });

  router.post('/auth/admin/bootstrap', authLimiter, (req: Request, res: Response) => {
    if (isAdminConfigured()) {
      res.status(403).json({ error: 'Administrator account is already configured.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'Classroom Administrator';
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (email !== getConfiguredAdminEmail()) {
      res.status(400).json({ error: `Administrator email must be ${getConfiguredAdminEmail()}.` });
      return;
    }
    if (!isValidPassword(password)) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const now = Date.now();
    const passwordHash = hashPassword(password);
    const adminId = 'admin_root';

    try {
      db.prepare(`
        INSERT INTO admins (id, email, name, password_hash, avatar_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, ?, ?)
      `).run(adminId, email, name, passwordHash, now, now);
    } catch {
      res.status(403).json({ error: 'Administrator account is already configured.' });
      return;
    }

    const session = createSession({ userId: adminId, role: 'admin', rememberMe: true });
    setSessionCookie(res, req, session.token, true);

    recordAuditLog({
      actorId: adminId,
      actorEmail: email,
      action: 'ADMIN_BOOTSTRAPPED',
      targetType: 'admin',
      targetId: adminId,
      details: 'Initial administrator password configured.',
    });

    res.status(201).json({
      token: session.token,
      user: {
        id: adminId,
        role: 'admin',
        name,
        email,
        avatarUrl: null,
        passwordManagedByEnv: false,
      },
    });
  });

  // ── Admin login ──────────────────────────────────────────────────
  router.post('/auth/admin/login', authLimiter, (req: Request, res: Response) => {
    if (!isAdminConfigured()) {
      res.status(409).json({
        error: 'Administrator password has not been set up yet.',
        code: 'ADMIN_SETUP_REQUIRED',
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rememberMe = Boolean(body.rememberMe);

    if (!email || !password) {
      res.status(401).json({ error: 'Invalid login details.' });
      return;
    }

    const result = verifyAdminCredentials(email, password);
    if (!result.ok) {
      res.status(401).json({ error: 'Invalid login details.' });
      return;
    }

    const session = createSession({ userId: result.adminId, role: 'admin', rememberMe });
    setSessionCookie(res, req, session.token, rememberMe);

    recordAuditLog({
      actorId: result.adminId,
      actorEmail: result.email,
      action: 'ADMIN_LOGIN',
      targetType: 'admin',
      targetId: result.adminId,
      details: 'Administrator signed in.',
    });

    res.json({
      token: session.token,
      user: {
        id: result.adminId,
        role: 'admin',
        name: result.name,
        email: result.email,
        avatarUrl: result.avatarUrl,
        passwordManagedByEnv: getEnvAdminPassword().length > 0,
      },
    });
  });

  // ── Student login ────────────────────────────────────────────────
  router.post('/auth/login', authLimiter, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rememberMe = Boolean(body.rememberMe);

    if (!username || !password) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const student = db
      .prepare(`
        SELECT id, name, username, admission_number, password_hash, avatar_url, bio, status,
               can_message, in_class_group, must_change_password, last_seen_at
        FROM students WHERE username_lower = ?
      `)
      .get(username.toLowerCase()) as
      | {
          id: string;
          name: string;
          username: string;
          admission_number: string;
          password_hash: string;
          avatar_url: string | null;
          bio: string;
          status: StudentStatus;
          can_message: number;
          in_class_group: number;
          must_change_password: number;
          last_seen_at: number | null;
        }
      | undefined;

    if (!student || !verifyPassword(password, student.password_hash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (student.status === 'disabled') {
      res.status(403).json({
        error: 'Your account has been disabled.',
        code: 'ACCOUNT_DISABLED',
      });
      return;
    }

    if (student.status === 'pending') {
      res.status(403).json({
        error: 'Your account is pending administrator approval.',
        code: 'ACCOUNT_PENDING',
      });
      return;
    }

    const now = Date.now();
    db.prepare('UPDATE students SET last_login_at = ?, last_seen_at = ?, updated_at = ? WHERE id = ?').run(
      now,
      now,
      now,
      student.id
    );

    const session = createSession({ userId: student.id, role: 'student', rememberMe });
    setSessionCookie(res, req, session.token, rememberMe);

    const effectiveCanMessage = student.status === 'active' && Boolean(student.can_message);

    res.json({
      token: session.token,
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
        lastSeenAt: now,
      },
    });
  });

  // ── Optional student registration (only when admin turns it ON) ──
  router.post('/auth/register-request', authLimiter, (req: Request, res: Response) => {
    const settings = getAppSettings();
    if (!settings.allowRegistration) {
      res.status(403).json({ error: 'Student registration is disabled by the administrator.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const admissionNumber = typeof body.admissionNumber === 'string' ? body.admissionNumber.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!isValidName(name)) {
      res.status(400).json({ error: 'Please enter your full name (2-80 characters).' });
      return;
    }
    if (!isValidAdmissionNumber(admissionNumber)) {
      res.status(400).json({ error: 'Admission number must be 2-32 letters, numbers, dashes, or slashes.' });
      return;
    }
    if (!isValidUsername(username)) {
      res.status(400).json({ error: 'Username must be 3-32 characters (letters, numbers, dot, underscore, dash).' });
      return;
    }
    if (!isValidPassword(password)) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const dupUser = db.prepare('SELECT id FROM students WHERE username_lower = ?').get(username.toLowerCase());
    if (dupUser) {
      res.status(409).json({ error: 'This username is already taken.' });
      return;
    }

    const dupAdm = db
      .prepare('SELECT id FROM students WHERE admission_number_lower = ?')
      .get(admissionNumber.toLowerCase());
    if (dupAdm) {
      res.status(409).json({ error: 'This admission number is already registered.' });
      return;
    }

    const now = Date.now();
    const id = generateId('stu');
    db.prepare(`
      INSERT INTO students (
        id, name, admission_number, admission_number_lower, username, username_lower,
        password_hash, avatar_url, bio, status, can_message, in_class_group, must_change_password,
        last_seen_at, last_login_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '', 'pending', 1, 1, 0, NULL, NULL, ?, ?)
    `).run(id, name, admissionNumber, admissionNumber.toLowerCase(), username, username.toLowerCase(), hashPassword(password), now, now);

    recordAuditLog({
      actorId: id,
      actorEmail: username,
      action: 'STUDENT_REGISTRATION_REQUESTED',
      targetType: 'student',
      targetId: id,
      details: `Pending account requested by ${name} (${username}).`,
    });

    res.status(201).json({
      message: 'Account request submitted. Your administrator must approve and activate your account before you can sign in.',
    });
  });

  // ── Session hydration & logout ───────────────────────────────────
  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({ user: req.authContext!.user });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const rawToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : (req.cookies?.['mc_session'] as string | undefined);

    if (rawToken) {
      revokeSessionToken(rawToken);
    }
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  // ── Student routes ───────────────────────────────────────────────
  router.post('/student/change-password', requireAuth, (req: Request, res: Response) => {
    const ctx = req.authContext!;
    if (ctx.user.role !== 'student') {
      res.status(403).json({ error: 'Student access required.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (!currentPassword || !newPassword || !confirmPassword) {
      res.status(400).json({ error: 'All password fields are required.' });
      return;
    }
    if (!isValidPassword(newPassword)) {
      res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'New password and confirmation do not match.' });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ error: 'New password must be different from your current password.' });
      return;
    }

    const row = db
      .prepare('SELECT password_hash FROM students WHERE id = ?')
      .get(ctx.user.id) as { password_hash: string } | undefined;

    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    const newHash = hashPassword(newPassword);
    const now = Date.now();
    db.prepare(`
      UPDATE students
      SET password_hash = ?, must_change_password = 0, password_changed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(newHash, now, now, ctx.user.id);

    const prevSess = db
      .prepare('SELECT remember_me FROM sessions WHERE token_hash = ?')
      .get(ctx.tokenHash) as { remember_me: number } | undefined;
    const rememberMe = prevSess ? Boolean(prevSess.remember_me) : true;

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(ctx.user.id);
    const rotated = createSession({ userId: ctx.user.id, role: 'student', rememberMe });
    setSessionCookie(res, req, rotated.token, rememberMe);

    res.json({
      ok: true,
      token: rotated.token,
      user: {
        ...ctx.user,
        mustChangePassword: false,
      },
    });
  });

  router.put('/student/profile', requireAuth, requireStudent, (req: Request, res: Response) => {
    const settings = getAppSettings();
    if (!settings.allowProfileEdit) {
      res.status(403).json({ error: 'Profile editing has been disabled by the administrator.' });
      return;
    }

    const ctx = req.authContext!;
    const body = req.body as Record<string, unknown>;
    const bio = typeof body.bio === 'string' ? body.bio.trim().slice(0, 240) : ctx.user.bio || '';
    const avatarUrl =
      body.avatarUrl === null
        ? null
        : body.avatarUrl !== undefined
          ? sanitizeSafeImageUrl(body.avatarUrl)
          : ctx.user.avatarUrl;

    if (body.avatarUrl !== undefined && body.avatarUrl !== null && body.avatarUrl !== '' && !avatarUrl) {
      res.status(400).json({ error: 'Please upload a valid PNG, JPG, GIF, or WEBP image.' });
      return;
    }

    const now = Date.now();
    db.prepare('UPDATE students SET avatar_url = ?, bio = ?, updated_at = ? WHERE id = ?').run(
      avatarUrl,
      bio,
      now,
      ctx.user.id
    );

    const updatedUser = {
      ...ctx.user,
      avatarUrl,
      bio,
    };

    broadcastToAll({
      type: 'student:profile_updated',
      studentId: ctx.user.id,
      avatarUrl,
      bio,
    });

    res.json({ user: updatedUser });
  });

  function buildStudentAnnouncements(studentId: string): AnnouncementRecord[] {
    const rows = db
      .prepare('SELECT * FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 40')
      .all() as Record<string, unknown>[];

    return rows
      .map(toAnnouncementRecord)
      .filter((a) => a.targetScope === 'all' || a.targetStudentIds.includes(studentId));
  }

  function buildStudentClassGroupSummary(userId: string, inClassGroup: boolean): ClassGroupSummary | null {
    if (!inClassGroup) return null;

    const settings = getAppSettings();
    const memberCount = (
      db
        .prepare("SELECT COUNT(*) AS cnt FROM students WHERE status IN ('active', 'restricted') AND in_class_group = 1")
        .get() as { cnt: number }
    ).cnt;

    const readRow = db.prepare('SELECT last_read_at FROM group_reads WHERE user_id = ?').get(userId) as
      | { last_read_at: number }
      | undefined;
    const lastReadAt = readRow ? readRow.last_read_at : 0;

    const unreadCount = (
      db
        .prepare(`
          SELECT COUNT(*) AS cnt FROM messages
          WHERE conversation_id = ? AND is_deleted = 0 AND created_at > ? AND sender_id != ?
        `)
        .get(CLASS_GROUP_ID, lastReadAt, userId) as { cnt: number }
    ).cnt;

    const lastMsg = db
      .prepare(`
        SELECT m.content, m.attachment_name, m.created_at, m.sender_role, s.name AS sender_name, a.name AS admin_name
        FROM messages m
        LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
        LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
        WHERE m.conversation_id = ? AND m.is_deleted = 0
        ORDER BY m.created_at DESC
        LIMIT 1
      `)
      .get(CLASS_GROUP_ID) as
      | {
          content: string;
          attachment_name: string | null;
          created_at: number;
          sender_role: string;
          sender_name: string | null;
          admin_name: string | null;
        }
      | undefined;

    return {
      id: CLASS_GROUP_ID,
      name: settings.groupName,
      image: settings.groupImage,
      memberCount,
      unreadCount,
      lastMessagePreview: lastMsg
        ? lastMsg.content || (lastMsg.attachment_name ? `Attachment: ${lastMsg.attachment_name}` : '')
        : null,
      lastMessageAt: lastMsg ? lastMsg.created_at : null,
      lastMessageSenderName: lastMsg
        ? lastMsg.sender_role === 'admin'
          ? lastMsg.admin_name || 'Administrator'
          : lastMsg.sender_name || 'Classmate'
        : null,
    };
  }

  function buildStudentConversations(me: string): ConversationSummary[] {
    const onlineSet = new Set(getOnlineStudentIds());
    const convRows = db
      .prepare(`
        SELECT c.id, c.participant1_id, c.participant2_id, c.last_message_preview, c.last_message_at, c.last_message_sender_id, c.created_at,
               s.id AS peer_id, s.name AS peer_name, s.username AS peer_username, s.admission_number AS peer_adm,
               s.avatar_url AS peer_avatar, s.bio AS peer_bio, s.status AS peer_status, s.can_message AS peer_can_message,
               s.in_class_group AS peer_in_group, s.last_seen_at AS peer_last_seen, s.last_login_at AS peer_last_login,
               (
                 SELECT COUNT(*) FROM messages m
                 WHERE m.conversation_id = c.id
                   AND m.receiver_id = ?
                   AND m.status != 'read'
                   AND m.is_deleted = 0
               ) AS unread_count
        FROM conversations c
        JOIN students s ON s.id = CASE WHEN c.participant1_id = ? THEN c.participant2_id ELSE c.participant1_id END
        WHERE c.id != ? AND (c.participant1_id = ? OR c.participant2_id = ?)
        ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
        LIMIT 60
      `)
      .all(me, me, CLASS_GROUP_ID, me, me) as Record<string, unknown>[];

    return convRows.map((row) => {
      const peerId = String(row.peer_id);
      const peerStatus = String(row.peer_status) as StudentStatus;
      return {
        id: String(row.id),
        peer: {
          id: peerId,
          name: String(row.peer_name),
          username: String(row.peer_username),
          admissionNumber: String(row.peer_adm),
          avatarUrl: row.peer_avatar ? String(row.peer_avatar) : null,
          bio: row.peer_bio ? String(row.peer_bio) : '',
          status: peerStatus,
          canMessage: peerStatus === 'active' && Boolean(row.peer_can_message),
          inClassGroup: Boolean(row.peer_in_group),
          online: (peerStatus === 'active' || peerStatus === 'restricted') && onlineSet.has(peerId),
          lastSeenAt: row.peer_last_seen ? Number(row.peer_last_seen) : null,
          lastLoginAt: row.peer_last_login ? Number(row.peer_last_login) : null,
        },
        lastMessagePreview: row.last_message_preview ? String(row.last_message_preview) : null,
        lastMessageAt: row.last_message_at ? Number(row.last_message_at) : null,
        lastMessageSenderId: row.last_message_sender_id ? String(row.last_message_sender_id) : null,
        unreadCount: Number(row.unread_count || 0),
        createdAt: Number(row.created_at),
      };
    });
  }

  // Combined student sidebar bootstrap (reduces cold-start fan-out on serverless hosts)
  router.get('/student/bootstrap', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    res.json({
      conversations: buildStudentConversations(me.id),
      classGroup: buildStudentClassGroupSummary(me.id, Boolean(me.inClassGroup)),
      announcements: buildStudentAnnouncements(me.id),
    });
  });

  // Announcements for active/restricted students
  router.get('/student/announcements', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    res.json({ announcements: buildStudentAnnouncements(me) });
  });

  // Classmates directory (active & restricted approved students, never disabled/pending)
  router.get('/student/classmates', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const onlineSet = new Set(getOnlineStudentIds());

    let rows: Record<string, unknown>[];
    if (q) {
      const pattern = `%${q}%`;
      rows = db
        .prepare(`
          SELECT id, name, username, admission_number, avatar_url, bio, status, can_message, in_class_group, last_seen_at, last_login_at
          FROM students
          WHERE id != ? AND status IN ('active', 'restricted')
            AND (lower(name) LIKE ? OR lower(username) LIKE ? OR lower(admission_number) LIKE ?)
          ORDER BY name ASC
          LIMIT 50
        `)
        .all(me, pattern, pattern, pattern) as Record<string, unknown>[];
    } else {
      rows = db
        .prepare(`
          SELECT id, name, username, admission_number, avatar_url, bio, status, can_message, in_class_group, last_seen_at, last_login_at
          FROM students
          WHERE id != ? AND status IN ('active', 'restricted')
          ORDER BY name ASC
          LIMIT 50
        `)
        .all(me) as Record<string, unknown>[];
    }

    res.json({
      classmates: rows.map((row) => toStudentPublic(row, onlineSet)),
    });
  });

  // Class Group summary + messages
  router.get('/student/class-group', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    res.json({
      classGroup: buildStudentClassGroupSummary(me.id, Boolean(me.inClassGroup)),
    });
  });

  router.get('/student/class-group/messages', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    if (!me.inClassGroup) {
      res.status(403).json({ error: 'You do not have access to the Class Group.' });
      return;
    }

    const limitRaw = Number(req.query.limit || 40);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 10), 80) : 40;
    const beforeRaw = req.query.before ? Number(req.query.before) : null;

    let rows: Record<string, unknown>[];
    if (beforeRaw && Number.isFinite(beforeRaw)) {
      rows = db
        .prepare(`
          SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
                 a.name AS admin_sender_name, a.avatar_url AS admin_sender_avatar,
                 r.id AS r_id, r.sender_id AS r_sender_id, r.sender_role AS r_sender_role, r.content AS r_content, r.is_deleted AS r_deleted,
                 rs.name AS r_sender_name
          FROM messages m
          LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
          LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
          LEFT JOIN messages r ON r.id = m.reply_to_id
          LEFT JOIN students rs ON rs.id = r.sender_id AND r.sender_role = 'student'
          WHERE m.conversation_id = ? AND m.is_deleted = 0 AND m.created_at < ?
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(CLASS_GROUP_ID, beforeRaw, limit + 1) as Record<string, unknown>[];
    } else {
      rows = db
        .prepare(`
          SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
                 a.name AS admin_sender_name, a.avatar_url AS admin_sender_avatar,
                 r.id AS r_id, r.sender_id AS r_sender_id, r.sender_role AS r_sender_role, r.content AS r_content, r.is_deleted AS r_deleted,
                 rs.name AS r_sender_name
          FROM messages m
          LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
          LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
          LEFT JOIN messages r ON r.id = m.reply_to_id
          LEFT JOIN students rs ON rs.id = r.sender_id AND r.sender_role = 'student'
          WHERE m.conversation_id = ? AND m.is_deleted = 0
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(CLASS_GROUP_ID, limit + 1) as Record<string, unknown>[];
    }

    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit).reverse();

    const pinnedRows = db
      .prepare(`
        SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
               a.name AS admin_sender_name, a.avatar_url AS admin_sender_avatar
        FROM messages m
        LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
        LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
        WHERE m.conversation_id = ? AND m.is_deleted = 0 AND m.is_pinned = 1
        ORDER BY m.created_at DESC
        LIMIT 10
      `)
      .all(CLASS_GROUP_ID) as Record<string, unknown>[];

    const now = Date.now();
    db.prepare(`
      INSERT INTO group_reads (user_id, last_read_at) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at
    `).run(me.id, now);

    res.json({
      messages: sliced.map((r) => mapMessageRow(r)),
      pinnedMessages: pinnedRows.map((r) => mapMessageRow(r)),
      hasMore,
    });
  });

  router.post('/student/class-group/read', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    if (!me.inClassGroup) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const now = Date.now();
    db.prepare(`
      INSERT INTO group_reads (user_id, last_read_at) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at
    `).run(me.id, now);
    res.json({ ok: true });
  });

  router.post(
    '/student/class-group/messages',
    requireAuth,
    requireStudent,
    messageLimiter,
    (req: Request, res: Response) => {
      const me = req.authContext!.user;
      const settings = getAppSettings();

      if (!me.inClassGroup) {
        res.status(403).json({ error: 'You have been removed from the Class Group by the administrator.' });
        return;
      }
      if (!settings.allowMessaging || !settings.allowGroupMessaging) {
        res.status(403).json({ error: 'Class Group messaging is currently restricted by the administrator.' });
        return;
      }
      if (!me.canMessage || me.status === 'restricted') {
        res.status(403).json({ error: 'Your messaging access has been restricted by the administrator.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
      const replyToId = typeof body.replyToId === 'string' && body.replyToId.trim() ? body.replyToId.trim() : null;

      let attachment: ValidatedAttachment | null = null;
      if (body.attachment !== undefined && body.attachment !== null) {
        if (!settings.allowFileSharing) {
          res.status(403).json({ error: 'File sharing is disabled by the administrator.' });
          return;
        }
        attachment = validateAttachmentPayload(body.attachment);
        if (!attachment) {
          res.status(400).json({ error: 'Unsupported or oversized attachment (max 1.5MB PNG, JPG, WEBP, GIF, PDF, or TXT).' });
          return;
        }
      }

      if (!content && !attachment) {
        res.status(400).json({ error: 'Message cannot be empty.' });
        return;
      }

      let replyPreview: MessageRecord['replyTo'] = null;
      if (replyToId) {
        const replyRow = db
          .prepare(`
            SELECT m.id, m.sender_id, m.sender_role, m.content, m.is_deleted, s.name AS sender_name
            FROM messages m
            LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
            WHERE m.id = ? AND m.conversation_id = ? AND m.is_deleted = 0
          `)
          .get(replyToId, CLASS_GROUP_ID) as
          | { id: string; sender_id: string; sender_role: string; content: string; is_deleted: number; sender_name: string | null }
          | undefined;

        if (replyRow) {
          replyPreview = {
            id: replyRow.id,
            senderId: replyRow.sender_id,
            senderName: replyRow.sender_role === 'admin' ? 'Classroom Administrator' : replyRow.sender_name || 'Classmate',
            content: replyRow.content,
            isDeleted: false,
          };
        }
      }

      const messageId = generateId('msg');
      const now = Date.now();
      const storedAttachmentRef = attachment ? saveAttachmentToDisk(messageId, attachment) : null;
      const responseAttachment = attachment
        ? {
            name: attachment.name,
            type: attachment.type,
            data: resolveAttachmentUrl(messageId, storedAttachmentRef, 'student'),
          }
        : null;

      db.prepare(`
        INSERT INTO messages (
          id, conversation_id, sender_id, sender_role, receiver_id, content, reply_to_id,
          attachment_name, attachment_type, attachment_data, reactions_json, is_pinned, edited_at,
          status, read_at, is_deleted, deleted_by, created_at
        ) VALUES (?, ?, ?, 'student', 'all', ?, ?, ?, ?, ?, '{}', 0, NULL, 'delivered', NULL, 0, NULL, ?)
      `).run(
        messageId,
        CLASS_GROUP_ID,
        me.id,
        content,
        replyPreview ? replyPreview.id : null,
        attachment ? attachment.name : null,
        attachment ? attachment.type : null,
        storedAttachmentRef,
        now
      );

      refreshConversationPreview(CLASS_GROUP_ID);
      db.prepare(`
        INSERT INTO group_reads (user_id, last_read_at) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at
      `).run(me.id, now);

      const record: MessageRecord = {
        id: messageId,
        conversationId: CLASS_GROUP_ID,
        senderId: me.id,
        senderRole: 'student',
        receiverId: 'all',
        senderName: me.name,
        senderAvatarUrl: me.avatarUrl,
        content,
        replyToId: replyPreview ? replyPreview.id : null,
        replyTo: replyPreview,
        attachment: responseAttachment,
        reactions: [],
        isPinned: false,
        editedAt: null,
        status: 'delivered',
        readAt: null,
        createdAt: now,
      };

      broadcastToClassGroup({
        type: 'message:new',
        message: record,
      });

      res.status(201).json({ message: record });
    }
  );

  // Private 1-to-1 conversations
  router.get('/student/conversations', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    res.json({ conversations: buildStudentConversations(me) });
  });

  router.post('/student/conversations', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    const settings = getAppSettings();
    if (!settings.allowPrivateMessaging) {
      res.status(403).json({ error: 'Private messaging is disabled by the administrator.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const peerId = typeof body.peerId === 'string' ? body.peerId.trim() : '';

    if (!peerId || peerId === me) {
      res.status(400).json({ error: 'Please select a valid classmate.' });
      return;
    }

    const peer = db
      .prepare(`
        SELECT id, name, username, admission_number, avatar_url, bio, status, can_message, in_class_group, last_seen_at, last_login_at
        FROM students WHERE id = ?
      `)
      .get(peerId) as Record<string, unknown> | undefined;

    if (!peer || (String(peer.status) !== 'active' && String(peer.status) !== 'restricted')) {
      res.status(404).json({ error: 'This student is no longer available.' });
      return;
    }

    const { id: convId, p1, p2 } = makeConversationId(me, peerId);
    const now = Date.now();

    let conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as Record<string, unknown> | undefined;

    if (!conv) {
      db.prepare(`
        INSERT INTO conversations (id, participant1_id, participant2_id, created_at)
        VALUES (?, ?, ?, ?)
      `).run(convId, p1, p2, now);
      conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as Record<string, unknown>;
    }

    const onlineSet = new Set(getOnlineStudentIds());
    const summary: ConversationSummary = {
      id: convId,
      peer: toStudentPublic(peer, onlineSet),
      lastMessagePreview: conv.last_message_preview ? String(conv.last_message_preview) : null,
      lastMessageAt: conv.last_message_at ? Number(conv.last_message_at) : null,
      lastMessageSenderId: conv.last_message_sender_id ? String(conv.last_message_sender_id) : null,
      unreadCount: 0,
      createdAt: Number(conv.created_at),
    };

    res.json({ conversation: summary });
  });

  router.get('/student/conversations/:conversationId/messages', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    const conversationId = String(req.params.conversationId || '');
    if (conversationId === CLASS_GROUP_ID) {
      res.status(400).json({ error: 'Use class-group endpoint.' });
      return;
    }

    const limitRaw = Number(req.query.limit || 40);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 10), 80) : 40;
    const beforeRaw = req.query.before ? Number(req.query.before) : null;

    const conv = db
      .prepare('SELECT * FROM conversations WHERE id = ?')
      .get(conversationId) as
      | { id: string; participant1_id: string; participant2_id: string }
      | undefined;

    if (!conv || (conv.participant1_id !== me && conv.participant2_id !== me)) {
      res.status(403).json({ error: 'You do not have permission to view this conversation.' });
      return;
    }

    const peerId = conv.participant1_id === me ? conv.participant2_id : conv.participant1_id;

    let rows: Record<string, unknown>[];
    if (beforeRaw && Number.isFinite(beforeRaw)) {
      rows = db
        .prepare(`
          SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
                 r.id AS r_id, r.sender_id AS r_sender_id, r.sender_role AS r_sender_role, r.content AS r_content, r.is_deleted AS r_deleted,
                 rs.name AS r_sender_name
          FROM messages m
          JOIN students s ON s.id = m.sender_id
          LEFT JOIN messages r ON r.id = m.reply_to_id
          LEFT JOIN students rs ON rs.id = r.sender_id
          WHERE m.conversation_id = ? AND m.is_deleted = 0 AND m.created_at < ?
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(conversationId, beforeRaw, limit + 1) as Record<string, unknown>[];
    } else {
      rows = db
        .prepare(`
          SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
                 r.id AS r_id, r.sender_id AS r_sender_id, r.sender_role AS r_sender_role, r.content AS r_content, r.is_deleted AS r_deleted,
                 rs.name AS r_sender_name
          FROM messages m
          JOIN students s ON s.id = m.sender_id
          LEFT JOIN messages r ON r.id = m.reply_to_id
          LEFT JOIN students rs ON rs.id = r.sender_id
          WHERE m.conversation_id = ? AND m.is_deleted = 0
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(conversationId, limit + 1) as Record<string, unknown>[];
    }

    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit).reverse();

    const now = Date.now();
    const unreadRows = db
      .prepare(`
        SELECT id FROM messages
        WHERE conversation_id = ? AND receiver_id = ? AND status != 'read' AND is_deleted = 0
      `)
      .all(conversationId, me) as { id: string }[];

    if (unreadRows.length > 0) {
      const settings = getAppSettings();
      db.prepare(`
        UPDATE messages
        SET status = 'read', read_at = ?
        WHERE conversation_id = ? AND receiver_id = ? AND status != 'read' AND is_deleted = 0
      `).run(now, conversationId, me);

      if (settings.allowReadReceipts) {
        sendToUser(peerId, {
          type: 'messages:read',
          conversationId,
          readerId: me,
          readAt: now,
          messageIds: unreadRows.map((u) => u.id),
        });
      }
    }

    res.json({ messages: sliced.map((r) => mapMessageRow(r)), hasMore });
  });

  router.post(
    '/student/conversations/:conversationId/messages',
    requireAuth,
    requireStudent,
    messageLimiter,
    (req: Request, res: Response) => {
      const me = req.authContext!.user;
      const settings = getAppSettings();

      if (!settings.allowMessaging || !settings.allowPrivateMessaging) {
        res.status(403).json({ error: 'Private messaging is currently paused by the administrator.' });
        return;
      }
      if (!me.canMessage || me.status === 'restricted') {
        res.status(403).json({ error: 'Your messaging access has been restricted by the administrator.' });
        return;
      }

      const conversationId = String(req.params.conversationId || '');
      const conv = db
        .prepare('SELECT * FROM conversations WHERE id = ?')
        .get(conversationId) as
        | { id: string; participant1_id: string; participant2_id: string }
        | undefined;

      if (!conv || (conv.participant1_id !== me.id && conv.participant2_id !== me.id)) {
        res.status(403).json({ error: 'You do not have permission to message in this conversation.' });
        return;
      }

      const peerId = conv.participant1_id === me.id ? conv.participant2_id : conv.participant1_id;
      const peer = db
        .prepare('SELECT id, name, status FROM students WHERE id = ?')
        .get(peerId) as { id: string; name: string; status: StudentStatus } | undefined;

      if (!peer || (peer.status !== 'active' && peer.status !== 'restricted')) {
        res.status(403).json({ error: 'This student is no longer available.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
      const replyToId = typeof body.replyToId === 'string' && body.replyToId.trim() ? body.replyToId.trim() : null;

      let attachment: ValidatedAttachment | null = null;
      if (body.attachment !== undefined && body.attachment !== null) {
        if (!settings.allowFileSharing) {
          res.status(403).json({ error: 'File sharing is disabled by the administrator.' });
          return;
        }
        attachment = validateAttachmentPayload(body.attachment);
        if (!attachment) {
          res.status(400).json({ error: 'Unsupported or oversized attachment (max 1.5MB PNG, JPG, WEBP, GIF, PDF, or TXT).' });
          return;
        }
      }

      if (!content && !attachment) {
        res.status(400).json({ error: 'Message cannot be empty.' });
        return;
      }

      let replyPreview: MessageRecord['replyTo'] = null;
      if (replyToId) {
        const replyRow = db
          .prepare(`
            SELECT m.id, m.sender_id, m.content, m.is_deleted, s.name AS sender_name
            FROM messages m
            JOIN students s ON s.id = m.sender_id
            WHERE m.id = ? AND m.conversation_id = ? AND m.is_deleted = 0
          `)
          .get(replyToId, conversationId) as
          | { id: string; sender_id: string; content: string; is_deleted: number; sender_name: string }
          | undefined;

        if (replyRow) {
          replyPreview = {
            id: replyRow.id,
            senderId: replyRow.sender_id,
            senderName: replyRow.sender_name,
            content: replyRow.content,
            isDeleted: false,
          };
        }
      }

      const messageId = generateId('msg');
      const now = Date.now();
      const initialStatus = isUserOnline(peerId) ? 'delivered' : 'sent';
      const storedAttachmentRef = attachment ? saveAttachmentToDisk(messageId, attachment) : null;
      const responseAttachment = attachment
        ? {
            name: attachment.name,
            type: attachment.type,
            data: resolveAttachmentUrl(messageId, storedAttachmentRef, 'student'),
          }
        : null;

      db.prepare(`
        INSERT INTO messages (
          id, conversation_id, sender_id, sender_role, receiver_id, content, reply_to_id,
          attachment_name, attachment_type, attachment_data, reactions_json, is_pinned, edited_at,
          status, read_at, is_deleted, deleted_by, created_at
        ) VALUES (?, ?, ?, 'student', ?, ?, ?, ?, ?, ?, '{}', 0, NULL, ?, NULL, 0, NULL, ?)
      `).run(
        messageId,
        conversationId,
        me.id,
        peerId,
        content,
        replyPreview ? replyPreview.id : null,
        attachment ? attachment.name : null,
        attachment ? attachment.type : null,
        storedAttachmentRef,
        initialStatus,
        now
      );

      refreshConversationPreview(conversationId);

      const record: MessageRecord = {
        id: messageId,
        conversationId,
        senderId: me.id,
        senderRole: 'student',
        receiverId: peerId,
        senderName: me.name,
        senderAvatarUrl: me.avatarUrl,
        content,
        replyToId: replyPreview ? replyPreview.id : null,
        replyTo: replyPreview,
        attachment: responseAttachment,
        reactions: [],
        isPinned: false,
        editedAt: null,
        status: initialStatus,
        readAt: null,
        createdAt: now,
      };

      sendToUser(peerId, { type: 'message:new', message: record });
      sendToUser(me.id, { type: 'message:new', message: record });

      res.status(201).json({ message: record });
    }
  );

  router.post('/student/conversations/:conversationId/read', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user.id;
    const conversationId = String(req.params.conversationId || '');
    const conv = db
      .prepare('SELECT participant1_id, participant2_id FROM conversations WHERE id = ?')
      .get(conversationId) as { participant1_id: string; participant2_id: string } | undefined;

    if (!conv || (conv.participant1_id !== me && conv.participant2_id !== me)) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const peerId = conv.participant1_id === me ? conv.participant2_id : conv.participant1_id;
    const unread = db
      .prepare(`
        SELECT id FROM messages
        WHERE conversation_id = ? AND receiver_id = ? AND status != 'read' AND is_deleted = 0
      `)
      .all(conversationId, me) as { id: string }[];

    if (unread.length > 0) {
      const now = Date.now();
      db.prepare(`
        UPDATE messages
        SET status = 'read', read_at = ?
        WHERE conversation_id = ? AND receiver_id = ? AND status != 'read' AND is_deleted = 0
      `).run(now, conversationId, me);

      if (getAppSettings().allowReadReceipts) {
        sendToUser(peerId, {
          type: 'messages:read',
          conversationId,
          readerId: me,
          readAt: now,
          messageIds: unread.map((u) => u.id),
        });
      }
    }

    res.json({ ok: true });
  });

  // Edit own message
  router.patch('/student/messages/:messageId', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    const settings = getAppSettings();
    if (!settings.allowMessageEdit) {
      res.status(403).json({ error: 'Message editing is disabled by the administrator.' });
      return;
    }
    if (!me.canMessage || me.status === 'restricted') {
      res.status(403).json({ error: 'Your messaging access has been restricted by the administrator.' });
      return;
    }

    const messageId = String(req.params.messageId || '');
    const body = req.body as Record<string, unknown>;
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
    if (!content) {
      res.status(400).json({ error: 'Message content cannot be empty.' });
      return;
    }

    const msg = db
      .prepare('SELECT id, conversation_id, sender_id, receiver_id, is_deleted FROM messages WHERE id = ?')
      .get(messageId) as
      | { id: string; conversation_id: string; sender_id: string; receiver_id: string; is_deleted: number }
      | undefined;

    if (!msg || msg.is_deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    if (msg.sender_id !== me.id) {
      res.status(403).json({ error: 'You can only edit your own messages.' });
      return;
    }

    const editedAt = Date.now();
    db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?').run(content, editedAt, messageId);
    refreshConversationPreview(msg.conversation_id);

    const payload = {
      type: 'message:updated',
      messageId: msg.id,
      conversationId: msg.conversation_id,
      content,
      editedAt,
    };

    if (msg.conversation_id === CLASS_GROUP_ID) {
      broadcastToClassGroup(payload);
    } else {
      sendToUser(msg.sender_id, payload);
      sendToUser(msg.receiver_id, payload);
    }

    res.json({ ok: true, content, editedAt });
  });

  // React with emoji on a message
  router.post('/student/messages/:messageId/react', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    const settings = getAppSettings();
    if (!settings.allowEmoji) {
      res.status(403).json({ error: 'Emoji reactions are disabled by the administrator.' });
      return;
    }

    const messageId = String(req.params.messageId || '');
    const body = req.body as Record<string, unknown>;
    const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
    if (!emoji || emoji.length > 12) {
      res.status(400).json({ error: 'Invalid emoji reaction.' });
      return;
    }

    const msg = db
      .prepare('SELECT id, conversation_id, sender_id, receiver_id, reactions_json, is_deleted FROM messages WHERE id = ?')
      .get(messageId) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          receiver_id: string;
          reactions_json: string;
          is_deleted: number;
        }
      | undefined;

    if (!msg || msg.is_deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    if (msg.conversation_id === CLASS_GROUP_ID) {
      if (!me.inClassGroup) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
    } else if (msg.sender_id !== me.id && msg.receiver_id !== me.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    let reactionMap: Record<string, string[]> = {};
    try {
      reactionMap = JSON.parse(msg.reactions_json || '{}') as Record<string, string[]>;
    } catch {
      reactionMap = {};
    }

    const currentUsers = Array.isArray(reactionMap[emoji]) ? reactionMap[emoji] : [];
    if (currentUsers.includes(me.id)) {
      reactionMap[emoji] = currentUsers.filter((id) => id !== me.id);
      if (reactionMap[emoji].length === 0) delete reactionMap[emoji];
    } else {
      reactionMap[emoji] = [...currentUsers, me.id];
    }

    const serialized = JSON.stringify(reactionMap);
    db.prepare('UPDATE messages SET reactions_json = ? WHERE id = ?').run(serialized, messageId);
    const reactions = parseReactions(serialized);

    const payload = {
      type: 'message:reacted',
      messageId: msg.id,
      conversationId: msg.conversation_id,
      reactions,
    };

    if (msg.conversation_id === CLASS_GROUP_ID) {
      broadcastToClassGroup(payload);
    } else {
      sendToUser(msg.sender_id, payload);
      sendToUser(msg.receiver_id, payload);
    }

    res.json({ reactions });
  });

  // Authorized student attachment download/preview
  router.get('/student/attachments/:messageId', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    const messageId = String(req.params.messageId || '');
    const msg = db
      .prepare(`
        SELECT id, conversation_id, sender_id, receiver_id, attachment_name, attachment_type, attachment_data, is_deleted
        FROM messages
        WHERE id = ?
      `)
      .get(messageId) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          receiver_id: string;
          attachment_name: string | null;
          attachment_type: string | null;
          attachment_data: string | null;
          is_deleted: number;
        }
      | undefined;

    if (!msg || msg.is_deleted || !msg.attachment_data) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    if (msg.conversation_id === CLASS_GROUP_ID) {
      if (!me.inClassGroup) {
        res.status(403).json({ error: 'You do not have access to this attachment.' });
        return;
      }
    } else if (msg.sender_id !== me.id && msg.receiver_id !== me.id) {
      res.status(403).json({ error: 'You do not have permission to view this attachment.' });
      return;
    }

    sendAttachmentResponse(res, req, msg);
  });

  // Delete own message
  router.delete('/student/messages/:messageId', requireAuth, requireStudent, (req: Request, res: Response) => {
    const me = req.authContext!.user;
    const settings = getAppSettings();
    if (!settings.allowMessageDelete) {
      res.status(403).json({ error: 'Message deletion is disabled by the administrator.' });
      return;
    }

    const messageId = String(req.params.messageId || '');
    const msg = db
      .prepare('SELECT id, conversation_id, sender_id, receiver_id, attachment_data, is_deleted FROM messages WHERE id = ?')
      .get(messageId) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          receiver_id: string;
          attachment_data: string | null;
          is_deleted: number;
        }
      | undefined;

    if (!msg || msg.is_deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    if (msg.sender_id !== me.id) {
      res.status(403).json({ error: 'You can only delete your own messages.' });
      return;
    }

    deleteStoredAttachment(msg.attachment_data);
    db.prepare(`
      UPDATE messages
      SET is_deleted = 1, content = '', attachment_name = NULL, attachment_type = NULL, attachment_data = NULL, is_pinned = 0, deleted_by = ?
      WHERE id = ?
    `).run(me.id, messageId);

    refreshConversationPreview(msg.conversation_id);

    const payload = {
      type: 'message:deleted',
      messageId: msg.id,
      conversationId: msg.conversation_id,
    };

    if (msg.conversation_id === CLASS_GROUP_ID) {
      broadcastToClassGroup(payload);
    } else {
      sendToUser(msg.sender_id, payload);
      sendToUser(msg.receiver_id, payload);
    }

    res.json({ ok: true });
  });

  // ── Admin routes (strictly requireAdmin) ─────────────────────────
  router.get('/admin/dashboard', requireAuth, requireAdmin, (_req: Request, res: Response) => {
    const counts = db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_count,
          SUM(CASE WHEN status = 'restricted' THEN 1 ELSE 0 END) AS restricted_count,
          SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled_count,
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count
        FROM students
      `)
      .get() as {
      total: number;
      active_count: number | null;
      restricted_count: number | null;
      disabled_count: number | null;
      pending_count: number | null;
    };

    const convCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM conversations WHERE id != ?').get(CLASS_GROUP_ID) as { cnt: number }
    ).cnt;
    const msgCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM messages WHERE is_deleted = 0').get() as { cnt: number }
    ).cnt;
    const annCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM announcements').get() as { cnt: number }
    ).cnt;

    const onlineStudents = getOnlineStudentIds().length;

    const dailyMessages: DailyMessageStat[] = [];
    const now = new Date();
    for (let offset = 6; offset >= 0; offset--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const startMs = day.getTime();
      const endMs = startMs + 24 * 60 * 60 * 1000;
      const row = db
        .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE is_deleted = 0 AND created_at >= ? AND created_at < ?')
        .get(startMs, endMs) as { cnt: number };
      const label = day.toLocaleDateString('en-US', { weekday: 'short' });
      const dateStr = day.toISOString().slice(0, 10);
      dailyMessages.push({ date: dateStr, label, count: row.cnt });
    }

    const recentRows = db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 12')
      .all() as Record<string, unknown>[];

    const recentActivity: AuditLogRecord[] = recentRows.map((r) => ({
      id: String(r.id),
      actorId: String(r.actor_id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      details: String(r.details),
      createdAt: Number(r.created_at),
    }));

    const stats: AdminDashboardStats = {
      totalStudents: Number(counts.total || 0),
      activeStudents: Number(counts.active_count || 0),
      restrictedStudents: Number(counts.restricted_count || 0),
      disabledStudents: Number(counts.disabled_count || 0),
      pendingStudents: Number(counts.pending_count || 0),
      onlineStudents,
      totalConversations: convCount,
      totalMessages: msgCount,
      totalAnnouncements: annCount,
      dailyMessages,
      recentActivity,
    };

    res.json({ stats });
  });

  router.get('/admin/students', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'created_at';
    const onlineSet = new Set(getOnlineStudentIds());

    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (q) {
      conditions.push('(lower(name) LIKE ? OR lower(username) LIKE ? OR lower(admission_number) LIKE ?)');
      const pat = `%${q}%`;
      params.push(pat, pat, pat);
    }
    if (status === 'active' || status === 'restricted' || status === 'disabled' || status === 'pending') {
      conditions.push('status = ?');
      params.push(status);
    }

    let orderSql = 'created_at DESC';
    if (sortBy === 'name') orderSql = 'lower(name) ASC';
    else if (sortBy === 'admission_number') orderSql = 'lower(admission_number) ASC';
    else if (sortBy === 'last_login') orderSql = 'COALESCE(last_login_at, 0) DESC';

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(`
        SELECT id, name, username, admission_number, avatar_url, bio, status, can_message, in_class_group,
               must_change_password, last_seen_at, last_login_at, created_at, updated_at
        FROM students
        ${whereSql}
        ORDER BY ${orderSql}
      `)
      .all(...params) as Record<string, unknown>[];

    res.json({
      students: rows.map((row) => toAdminStudent(row, onlineSet)),
    });
  });

  router.get('/admin/students/export', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const rows = db
      .prepare(`
        SELECT name, admission_number, username, status, can_message, in_class_group, last_login_at, created_at
        FROM students
        ORDER BY name ASC
      `)
      .all() as Record<string, unknown>[];

    const header = [
      'Student Name',
      'Admission Number',
      'Username',
      'Account Status',
      'Messaging Enabled',
      'In Class Group',
      'Last Login',
      'Created At',
    ].join(',');

    const lines = rows.map((row) =>
      [
        escapeCsvCell(String(row.name)),
        escapeCsvCell(String(row.admission_number)),
        escapeCsvCell(String(row.username)),
        escapeCsvCell(String(row.status)),
        escapeCsvCell(row.can_message ? 'Yes' : 'No'),
        escapeCsvCell(row.in_class_group ? 'Yes' : 'No'),
        escapeCsvCell(row.last_login_at ? new Date(Number(row.last_login_at)).toISOString() : 'Never'),
        escapeCsvCell(new Date(Number(row.created_at)).toISOString()),
      ].join(',')
    );

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'EXPORT_STUDENTS_CSV',
      targetType: 'students',
      details: `Exported ${rows.length} student records (passwords excluded).`,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="magic-chat-students.csv"');
    res.send([header, ...lines].join('\n'));
  });

  router.post('/admin/students', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const admissionNumber = typeof body.admissionNumber === 'string' ? body.admissionNumber.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const temporaryPassword = typeof body.temporaryPassword === 'string' ? body.temporaryPassword : '';
    const status: StudentStatus =
      body.status === 'disabled' || body.status === 'restricted' ? body.status : 'active';
    const canMessage = status === 'restricted' ? false : body.canMessage === undefined ? true : Boolean(body.canMessage);
    const inClassGroup = body.inClassGroup === undefined ? true : Boolean(body.inClassGroup);
    const mustChangePassword = body.mustChangePassword === undefined ? true : Boolean(body.mustChangePassword);
    const avatarUrl =
      body.avatarUrl !== undefined && body.avatarUrl !== null && body.avatarUrl !== ''
        ? sanitizeSafeImageUrl(body.avatarUrl)
        : null;

    if (!isValidName(name)) {
      res.status(400).json({ error: 'Student name must be 2 to 80 characters.' });
      return;
    }
    if (!isValidAdmissionNumber(admissionNumber)) {
      res.status(400).json({ error: 'Admission number must be 2 to 32 valid characters (letters, digits, -, _, /).' });
      return;
    }
    if (!isValidUsername(username)) {
      res.status(400).json({ error: 'Username must be 3 to 32 characters (letters, digits, ., _, -).' });
      return;
    }
    if (!isValidPassword(temporaryPassword)) {
      res.status(400).json({ error: 'Temporary password must be at least 8 characters.' });
      return;
    }
    if (body.avatarUrl && !avatarUrl) {
      res.status(400).json({ error: 'Invalid profile photo format.' });
      return;
    }

    const dupUsername = db.prepare('SELECT id FROM students WHERE username_lower = ?').get(username.toLowerCase());
    if (dupUsername) {
      res.status(409).json({ error: 'A student with this username already exists.' });
      return;
    }

    const dupAdmission = db
      .prepare('SELECT id FROM students WHERE admission_number_lower = ?')
      .get(admissionNumber.toLowerCase());
    if (dupAdmission) {
      res.status(409).json({ error: 'A student with this admission number already exists.' });
      return;
    }

    const now = Date.now();
    const id = generateId('stu');
    const passwordHash = hashPassword(temporaryPassword);

    db.prepare(`
      INSERT INTO students (
        id, name, admission_number, admission_number_lower, username, username_lower,
        password_hash, avatar_url, bio, status, can_message, in_class_group, must_change_password,
        last_seen_at, last_login_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, NULL, NULL, ?, ?)
    `).run(
      id,
      name,
      admissionNumber,
      admissionNumber.toLowerCase(),
      username,
      username.toLowerCase(),
      passwordHash,
      avatarUrl,
      status,
      canMessage ? 1 : 0,
      inClassGroup ? 1 : 0,
      mustChangePassword ? 1 : 0,
      now,
      now
    );

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'STUDENT_CREATED',
      targetType: 'student',
      targetId: id,
      details: `Created student ${name} (@${username}, Adm: ${admissionNumber}) with status ${status}.`,
    });

    const created = db.prepare('SELECT * FROM students WHERE id = ?').get(id) as Record<string, unknown>;
    res.status(201).json({
      student: toAdminStudent(created, new Set(getOnlineStudentIds())),
    });
  });

  router.patch('/admin/students/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = body.name !== undefined ? (typeof body.name === 'string' ? body.name.trim() : '') : String(existing.name);
    const admissionNumber =
      body.admissionNumber !== undefined
        ? typeof body.admissionNumber === 'string'
          ? body.admissionNumber.trim()
          : ''
        : String(existing.admission_number);
    const username =
      body.username !== undefined
        ? typeof body.username === 'string'
          ? body.username.trim()
          : ''
        : String(existing.username);

    const status: StudentStatus =
      body.status === 'active' || body.status === 'restricted' || body.status === 'disabled' || body.status === 'pending'
        ? body.status
        : (String(existing.status) as StudentStatus);

    const canMessage =
      status === 'restricted'
        ? false
        : body.canMessage !== undefined
          ? Boolean(body.canMessage)
          : status === 'active' && String(existing.status) === 'restricted'
            ? true
            : Boolean(existing.can_message);

    const inClassGroup =
      body.inClassGroup !== undefined ? Boolean(body.inClassGroup) : Boolean(existing.in_class_group);
    const mustChangePassword =
      body.mustChangePassword !== undefined ? Boolean(body.mustChangePassword) : Boolean(existing.must_change_password);

    let avatarUrl: string | null = existing.avatar_url ? String(existing.avatar_url) : null;
    if (body.avatarUrl === null || body.avatarUrl === '') {
      avatarUrl = null;
    } else if (body.avatarUrl !== undefined) {
      avatarUrl = sanitizeSafeImageUrl(body.avatarUrl);
      if (!avatarUrl) {
        res.status(400).json({ error: 'Invalid profile photo format.' });
        return;
      }
    }

    if (!isValidName(name)) {
      res.status(400).json({ error: 'Student name must be 2 to 80 characters.' });
      return;
    }
    if (!isValidAdmissionNumber(admissionNumber)) {
      res.status(400).json({ error: 'Invalid admission number format.' });
      return;
    }
    if (!isValidUsername(username)) {
      res.status(400).json({ error: 'Invalid username format.' });
      return;
    }

    const dupUsername = db
      .prepare('SELECT id FROM students WHERE username_lower = ? AND id != ?')
      .get(username.toLowerCase(), id);
    if (dupUsername) {
      res.status(409).json({ error: 'Another student already uses this username.' });
      return;
    }

    const dupAdmission = db
      .prepare('SELECT id FROM students WHERE admission_number_lower = ? AND id != ?')
      .get(admissionNumber.toLowerCase(), id);
    if (dupAdmission) {
      res.status(409).json({ error: 'Another student already uses this admission number.' });
      return;
    }

    const now = Date.now();
    db.prepare(`
      UPDATE students
      SET name = ?, admission_number = ?, admission_number_lower = ?, username = ?, username_lower = ?,
          avatar_url = ?, status = ?, can_message = ?, in_class_group = ?, must_change_password = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name,
      admissionNumber,
      admissionNumber.toLowerCase(),
      username,
      username.toLowerCase(),
      avatarUrl,
      status,
      canMessage ? 1 : 0,
      inClassGroup ? 1 : 0,
      mustChangePassword ? 1 : 0,
      now,
      id
    );

    if (status === 'disabled' || status === 'pending') {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      disconnectUser(id, 'Your account has been disabled.', 'ACCOUNT_DISABLED');
    } else {
      const effectiveCanMsg = status === 'active' && canMessage;
      sendToUser(id, {
        type: 'account:permissions',
        status,
        canMessage: effectiveCanMsg,
        inClassGroup,
        message:
          status === 'restricted' || !effectiveCanMsg
            ? 'Your messaging access has been restricted by the administrator.'
            : 'Your classroom messaging permissions were updated.',
      });
    }

    const prevStatus = String(existing.status);
    let action = 'STUDENT_EDITED';
    if (prevStatus !== status) {
      if (status === 'active') action = 'STUDENT_ENABLED';
      else if (status === 'restricted') action = 'STUDENT_RESTRICTED';
      else if (status === 'disabled') action = 'STUDENT_DISABLED';
    } else if (Boolean(existing.in_class_group) !== inClassGroup) {
      action = inClassGroup ? 'GROUP_MEMBER_RESTORED' : 'GROUP_MEMBER_REMOVED';
    }

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action,
      targetType: 'student',
      targetId: id,
      details: `Updated student ${name} (@${username}): status=${status}, canMessage=${canMessage}, inClassGroup=${inClassGroup}.`,
    });

    const updated = db.prepare('SELECT * FROM students WHERE id = ?').get(id) as Record<string, unknown>;
    res.json({
      student: toAdminStudent(updated, new Set(getOnlineStudentIds())),
    });
  });

  router.post('/admin/students/:id/reset-password', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const student = db
      .prepare('SELECT id, name, username FROM students WHERE id = ?')
      .get(id) as { id: string; name: string; username: string } | undefined;

    if (!student) {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const mustChangePassword = body.mustChangePassword === undefined ? true : Boolean(body.mustChangePassword);

    if (!isValidPassword(newPassword)) {
      res.status(400).json({ error: 'Temporary password must be at least 8 characters.' });
      return;
    }

    const now = Date.now();
    db.prepare(`
      UPDATE students
      SET password_hash = ?, must_change_password = ?, password_changed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(hashPassword(newPassword), mustChangePassword ? 1 : 0, now, now, id);

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    disconnectUser(id, 'Your password was reset by the administrator. Please log in again.', 'PASSWORD_RESET');

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'PASSWORD_RESET',
      targetType: 'student',
      targetId: id,
      details: `Reset password for ${student.name} (@${student.username}).`,
    });

    res.json({ ok: true });
  });

  router.delete('/admin/students/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const student = db
      .prepare('SELECT id, name, username, admission_number FROM students WHERE id = ?')
      .get(id) as { id: string; name: string; username: string; admission_number: string } | undefined;

    if (!student) {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    disconnectUser(id, 'Your account is no longer active.', 'ACCOUNT_DELETED');

    const attachmentRows = db
      .prepare("SELECT attachment_data FROM messages WHERE (sender_id = ? OR receiver_id = ?) AND attachment_data LIKE 'file:%'")
      .all(id, id) as { attachment_data: string }[];
    for (const attRow of attachmentRows) {
      deleteStoredAttachment(attRow.attachment_data);
    }

    db.prepare('DELETE FROM group_reads WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?').run(id, id);
    db.prepare('DELETE FROM conversations WHERE participant1_id = ? OR participant2_id = ?').run(id, id);
    db.prepare('DELETE FROM students WHERE id = ?').run(id);

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'STUDENT_DELETED',
      targetType: 'student',
      targetId: id,
      details: `Permanently deleted student ${student.name} (@${student.username}, Adm: ${student.admission_number}).`,
    });

    res.json({ ok: true });
  });

  // ── Admin attachment download/preview ────────────────────────────
  router.get('/admin/attachments/:messageId', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const messageId = String(req.params.messageId || '');
    const msg = db
      .prepare(`
        SELECT attachment_name, attachment_type, attachment_data, is_deleted
        FROM messages
        WHERE id = ?
      `)
      .get(messageId) as
      | {
          attachment_name: string | null;
          attachment_type: string | null;
          attachment_data: string | null;
          is_deleted: number;
        }
      | undefined;

    if (!msg || msg.is_deleted || !msg.attachment_data) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    sendAttachmentResponse(res, req, msg);
  });

  // ── Admin Class Group Control ────────────────────────────────────
  router.get('/admin/class-group/messages', requireAuth, requireAdmin, (_req: Request, res: Response) => {
    const rows = db
      .prepare(`
        SELECT m.*, s.name AS sender_name, s.avatar_url AS sender_avatar,
               a.name AS admin_sender_name, a.avatar_url AS admin_sender_avatar,
               r.id AS r_id, r.sender_id AS r_sender_id, r.sender_role AS r_sender_role, r.content AS r_content, r.is_deleted AS r_deleted,
               rs.name AS r_sender_name
        FROM messages m
        LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
        LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
        LEFT JOIN messages r ON r.id = m.reply_to_id
        LEFT JOIN students rs ON rs.id = r.sender_id AND r.sender_role = 'student'
        WHERE m.conversation_id = ? AND m.is_deleted = 0
        ORDER BY m.created_at DESC
        LIMIT 80
      `)
      .all(CLASS_GROUP_ID) as Record<string, unknown>[];

    res.json({ messages: rows.reverse().map((r) => mapMessageRow(r, 'admin')) });
  });

  router.post('/admin/class-group/messages', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const ctx = req.authContext!;
    const body = req.body as Record<string, unknown>;
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
    const isPinned = Boolean(body.isPinned);

    if (!content) {
      res.status(400).json({ error: 'Message content cannot be empty.' });
      return;
    }

    const messageId = generateId('msg');
    const now = Date.now();
    db.prepare(`
      INSERT INTO messages (
        id, conversation_id, sender_id, sender_role, receiver_id, content, reply_to_id,
        attachment_name, attachment_type, attachment_data, reactions_json, is_pinned, edited_at,
        status, read_at, is_deleted, deleted_by, created_at
      ) VALUES (?, ?, ?, 'admin', 'all', ?, NULL, NULL, NULL, NULL, '{}', ?, NULL, 'delivered', NULL, 0, NULL, ?)
    `).run(messageId, CLASS_GROUP_ID, ctx.user.id, content, isPinned ? 1 : 0, now);

    refreshConversationPreview(CLASS_GROUP_ID);

    const record: MessageRecord = {
      id: messageId,
      conversationId: CLASS_GROUP_ID,
      senderId: ctx.user.id,
      senderRole: 'admin',
      receiverId: 'all',
      senderName: ctx.user.name,
      senderAvatarUrl: ctx.user.avatarUrl,
      content,
      replyToId: null,
      replyTo: null,
      attachment: null,
      reactions: [],
      isPinned,
      editedAt: null,
      status: 'delivered',
      readAt: null,
      createdAt: now,
    };

    broadcastToClassGroup({ type: 'message:new', message: record });

    recordAuditLog({
      actorId: ctx.user.id,
      actorEmail: ctx.user.email || getConfiguredAdminEmail(),
      action: 'CLASS_GROUP_ADMIN_MESSAGE',
      targetType: 'class_group',
      targetId: messageId,
      details: `Posted admin message in Class Group${isPinned ? ' (pinned)' : ''}.`,
    });

    res.status(201).json({ message: record });
  });

  router.post('/admin/messages/:id/pin', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const msg = db
      .prepare('SELECT id, conversation_id, is_pinned, is_deleted FROM messages WHERE id = ?')
      .get(id) as { id: string; conversation_id: string; is_pinned: number; is_deleted: number } | undefined;

    if (!msg || msg.is_deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const nextPinned = !Boolean(msg.is_pinned);
    db.prepare('UPDATE messages SET is_pinned = ? WHERE id = ?').run(nextPinned ? 1 : 0, id);

    if (msg.conversation_id === CLASS_GROUP_ID) {
      broadcastToClassGroup({
        type: 'message:pinned',
        messageId: id,
        conversationId: CLASS_GROUP_ID,
        isPinned: nextPinned,
      });
    }

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: nextPinned ? 'MESSAGE_PINNED' : 'MESSAGE_UNPINNED',
      targetType: 'message',
      targetId: id,
      details: `${nextPinned ? 'Pinned' : 'Unpinned'} message ${id}.`,
    });

    res.json({ ok: true, isPinned: nextPinned });
  });

  // ── Admin Announcements ──────────────────────────────────────────
  router.get('/admin/announcements', requireAuth, requireAdmin, (_req: Request, res: Response) => {
    const rows = db
      .prepare('SELECT * FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 80')
      .all() as Record<string, unknown>[];
    res.json({ announcements: rows.map(toAnnouncementRecord) });
  });

  router.post('/admin/announcements', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 100) : 'CLASS ANNOUNCEMENT';
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
    const targetScope = body.targetScope === 'selected' ? 'selected' : 'all';
    const isPinned = Boolean(body.isPinned);
    const targetStudentIds = Array.isArray(body.targetStudentIds)
      ? body.targetStudentIds.filter((x): x is string => typeof x === 'string')
      : [];

    if (!content) {
      res.status(400).json({ error: 'Announcement message cannot be empty.' });
      return;
    }
    if (targetScope === 'selected' && targetStudentIds.length === 0) {
      res.status(400).json({ error: 'Please select at least one student for targeted announcement.' });
      return;
    }

    const id = generateId('ann');
    const now = Date.now();
    db.prepare(`
      INSERT INTO announcements (id, title, content, target_scope, target_student_ids_json, is_pinned, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title,
      content,
      targetScope,
      JSON.stringify(targetStudentIds),
      isPinned ? 1 : 0,
      req.authContext!.user.id,
      now,
      now
    );

    const record = toAnnouncementRecord(
      db.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown>
    );

    if (targetScope === 'all') {
      broadcastToAll({ type: 'announcement:new', announcement: record });
    } else {
      for (const sid of targetStudentIds) {
        sendToUser(sid, { type: 'announcement:new', announcement: record });
      }
      sendToUser(req.authContext!.user.id, { type: 'announcement:new', announcement: record });
    }

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'ANNOUNCEMENT_CREATED',
      targetType: 'announcement',
      targetId: id,
      details: `Created announcement "${title}" (${targetScope}${isPinned ? ', pinned' : ''}).`,
    });

    res.status(201).json({ announcement: record });
  });

  router.patch('/admin/announcements/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Announcement not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 100) : String(existing.title);
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : String(existing.content);
    const isPinned = body.isPinned !== undefined ? Boolean(body.isPinned) : Boolean(existing.is_pinned);
    const targetScope =
      body.targetScope === 'selected' || body.targetScope === 'all'
        ? body.targetScope
        : (String(existing.target_scope) as 'all' | 'selected');
    const targetStudentIds = Array.isArray(body.targetStudentIds)
      ? body.targetStudentIds.filter((x): x is string => typeof x === 'string')
      : (JSON.parse(String(existing.target_student_ids_json || '[]')) as string[]);

    if (!content) {
      res.status(400).json({ error: 'Announcement message cannot be empty.' });
      return;
    }

    const now = Date.now();
    db.prepare(`
      UPDATE announcements
      SET title = ?, content = ?, target_scope = ?, target_student_ids_json = ?, is_pinned = ?, updated_at = ?
      WHERE id = ?
    `).run(title, content, targetScope, JSON.stringify(targetStudentIds), isPinned ? 1 : 0, now, id);

    const updated = toAnnouncementRecord(
      db.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown>
    );
    broadcastToAll({ type: 'announcement:updated', announcement: updated });

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'ANNOUNCEMENT_UPDATED',
      targetType: 'announcement',
      targetId: id,
      details: `Updated announcement "${title}" (pinned=${isPinned}).`,
    });

    res.json({ announcement: updated });
  });

  router.delete('/admin/announcements/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const existing = db.prepare('SELECT id, title FROM announcements WHERE id = ?').get(id) as
      | { id: string; title: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Announcement not found.' });
      return;
    }

    db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
    broadcastToAll({ type: 'announcement:deleted', announcementId: id });

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'ANNOUNCEMENT_DELETED',
      targetType: 'announcement',
      targetId: id,
      details: `Deleted announcement "${existing.title}".`,
    });

    res.json({ ok: true });
  });

  // ── Admin conversations & message moderation ─────────────────────
  router.get('/admin/conversations', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const params: string[] = [CLASS_GROUP_ID];
    let whereSql = 'WHERE c.id != ?';

    if (q) {
      const pat = `%${q}%`;
      whereSql += `
        AND (lower(s1.name) LIKE ? OR lower(s1.username) LIKE ? OR lower(s1.admission_number) LIKE ?
           OR lower(s2.name) LIKE ? OR lower(s2.username) LIKE ? OR lower(s2.admission_number) LIKE ?
           OR lower(COALESCE(c.last_message_preview, '')) LIKE ?)
      `;
      params.push(pat, pat, pat, pat, pat, pat, pat);
    }

    const rows = db
      .prepare(`
        SELECT c.id, c.last_message_preview, c.last_message_at, c.created_at,
               s1.id AS p1_id, s1.name AS p1_name, s1.username AS p1_username, s1.admission_number AS p1_adm, s1.status AS p1_status, s1.avatar_url AS p1_avatar,
               s2.id AS p2_id, s2.name AS p2_name, s2.username AS p2_username, s2.admission_number AS p2_adm, s2.status AS p2_status, s2.avatar_url AS p2_avatar,
               (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.is_deleted = 0) AS msg_count
        FROM conversations c
        JOIN students s1 ON s1.id = c.participant1_id
        JOIN students s2 ON s2.id = c.participant2_id
        ${whereSql}
        ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
        LIMIT 80
      `)
      .all(...params) as Record<string, unknown>[];

    const conversations: AdminConversationItem[] = rows.map((r) => ({
      id: String(r.id),
      participant1: {
        id: String(r.p1_id),
        name: String(r.p1_name),
        username: String(r.p1_username),
        admissionNumber: String(r.p1_adm),
        status: String(r.p1_status) as StudentStatus,
        avatarUrl: r.p1_avatar ? String(r.p1_avatar) : null,
      },
      participant2: {
        id: String(r.p2_id),
        name: String(r.p2_name),
        username: String(r.p2_username),
        admissionNumber: String(r.p2_adm),
        status: String(r.p2_status) as StudentStatus,
        avatarUrl: r.p2_avatar ? String(r.p2_avatar) : null,
      },
      messageCount: Number(r.msg_count || 0),
      lastMessagePreview: r.last_message_preview ? String(r.last_message_preview) : null,
      lastMessageAt: r.last_message_at ? Number(r.last_message_at) : null,
      createdAt: Number(r.created_at),
    }));

    res.json({ conversations });
  });

  router.get('/admin/conversations/:id/messages', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const conversationId = String(req.params.id || '');
    const rows = db
      .prepare(`
        SELECT m.*,
               COALESCE(s.name, a.name, 'Administrator') AS sender_name,
               COALESCE(s.username, 'admin') AS sender_username,
               COALESCE(r.name, 'Class Group') AS receiver_name,
               COALESCE(r.username, 'group') AS receiver_username
        FROM messages m
        LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
        LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
        LEFT JOIN students r ON r.id = m.receiver_id
        WHERE m.conversation_id = ? AND m.is_deleted = 0
        ORDER BY m.created_at DESC
        LIMIT 80
      `)
      .all(conversationId) as Record<string, unknown>[];

    const messages: AdminMessageRecord[] = rows.reverse().map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      senderId: String(row.sender_id),
      senderRole: String(row.sender_role || 'student') as UserRole,
      receiverId: String(row.receiver_id),
      senderName: String(row.sender_name),
      senderUsername: String(row.sender_username),
      receiverName: String(row.receiver_name),
      receiverUsername: String(row.receiver_username),
      content: String(row.content),
      replyToId: row.reply_to_id ? String(row.reply_to_id) : null,
      attachment: row.attachment_data
        ? {
            name: String(row.attachment_name || 'file'),
            type: String(row.attachment_type || 'application/octet-stream'),
            data: resolveAttachmentUrl(String(row.id), row.attachment_data, 'admin'),
          }
        : null,
      reactions: parseReactions(row.reactions_json),
      isPinned: Boolean(row.is_pinned),
      editedAt: row.edited_at ? Number(row.edited_at) : null,
      status: String(row.status) as 'sent' | 'delivered' | 'read',
      readAt: row.read_at ? Number(row.read_at) : null,
      isDeleted: Boolean(row.is_deleted),
      deletedBy: row.deleted_by ? String(row.deleted_by) : null,
      createdAt: Number(row.created_at),
    }));

    res.json({ messages });
  });

  router.get('/admin/messages', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const params: string[] = [];
    let filterSql = '';

    if (q) {
      const pat = `%${q}%`;
      filterSql = `
        AND (lower(m.content) LIKE ? OR lower(COALESCE(s.name, a.name, '')) LIKE ? OR lower(COALESCE(s.username, '')) LIKE ? OR lower(COALESCE(r.name, '')) LIKE ?)
      `;
      params.push(pat, pat, pat, pat);
    }

    const rows = db
      .prepare(`
        SELECT m.*,
               COALESCE(s.name, a.name, 'Administrator') AS sender_name,
               COALESCE(s.username, 'admin') AS sender_username,
               COALESCE(r.name, 'Class Group') AS receiver_name,
               COALESCE(r.username, 'group') AS receiver_username
        FROM messages m
        LEFT JOIN students s ON s.id = m.sender_id AND m.sender_role = 'student'
        LEFT JOIN admins a ON a.id = m.sender_id AND m.sender_role = 'admin'
        LEFT JOIN students r ON r.id = m.receiver_id
        WHERE m.is_deleted = 0 ${filterSql}
        ORDER BY m.created_at DESC
        LIMIT 80
      `)
      .all(...params) as Record<string, unknown>[];

    const messages: AdminMessageRecord[] = rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      senderId: String(row.sender_id),
      senderRole: String(row.sender_role || 'student') as UserRole,
      receiverId: String(row.receiver_id),
      senderName: String(row.sender_name),
      senderUsername: String(row.sender_username),
      receiverName: String(row.receiver_name),
      receiverUsername: String(row.receiver_username),
      content: String(row.content),
      replyToId: row.reply_to_id ? String(row.reply_to_id) : null,
      attachment: row.attachment_data
        ? {
            name: String(row.attachment_name || 'file'),
            type: String(row.attachment_type || 'application/octet-stream'),
            data: resolveAttachmentUrl(String(row.id), row.attachment_data, 'admin'),
          }
        : null,
      reactions: parseReactions(row.reactions_json),
      isPinned: Boolean(row.is_pinned),
      editedAt: row.edited_at ? Number(row.edited_at) : null,
      status: String(row.status) as 'sent' | 'delivered' | 'read',
      readAt: row.read_at ? Number(row.read_at) : null,
      isDeleted: Boolean(row.is_deleted),
      deletedBy: row.deleted_by ? String(row.deleted_by) : null,
      createdAt: Number(row.created_at),
    }));

    res.json({ messages });
  });

  router.delete('/admin/messages/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const msg = db
      .prepare('SELECT id, conversation_id, sender_id, receiver_id, attachment_data, is_deleted FROM messages WHERE id = ?')
      .get(id) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          receiver_id: string;
          attachment_data: string | null;
          is_deleted: number;
        }
      | undefined;

    if (!msg || msg.is_deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    deleteStoredAttachment(msg.attachment_data);
    db.prepare(`
      UPDATE messages
      SET is_deleted = 1, content = '', attachment_name = NULL, attachment_type = NULL, attachment_data = NULL, is_pinned = 0, deleted_by = ?
      WHERE id = ?
    `).run(req.authContext!.user.id, id);

    refreshConversationPreview(msg.conversation_id);

    const payload = {
      type: 'message:deleted',
      messageId: msg.id,
      conversationId: msg.conversation_id,
    };

    if (msg.conversation_id === CLASS_GROUP_ID) {
      broadcastToClassGroup(payload);
    } else {
      sendToUser(msg.sender_id, payload);
      sendToUser(msg.receiver_id, payload);
    }

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: 'MESSAGE_DELETED_BY_ADMIN',
      targetType: 'message',
      targetId: id,
      details: `Removed message ${id} in ${msg.conversation_id === CLASS_GROUP_ID ? 'Class Group' : msg.conversation_id}.`,
    });

    res.json({ ok: true });
  });

  // ── Admin settings (General, Appearance, Permissions) ────────────
  router.put('/admin/settings', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const current = getAppSettings();
    const body = req.body as Record<string, unknown>;

    const appName =
      typeof body.appName === 'string' && body.appName.trim()
        ? body.appName.trim().slice(0, 48)
        : current.appName;
    const className =
      typeof body.className === 'string' && body.className.trim()
        ? body.className.trim().slice(0, 60)
        : current.className;
    const welcomeMessage =
      typeof body.welcomeMessage === 'string' && body.welcomeMessage.trim()
        ? body.welcomeMessage.trim().slice(0, 120)
        : current.welcomeMessage;
    const groupName =
      typeof body.groupName === 'string' && body.groupName.trim()
        ? body.groupName.trim().slice(0, 60)
        : current.groupName;

    let appLogo = current.appLogo;
    if (typeof body.appLogo === 'string' && body.appLogo.trim()) {
      const safeLogo = sanitizeSafeImageUrl(body.appLogo);
      if (!safeLogo) {
        res.status(400).json({ error: 'Invalid app logo image.' });
        return;
      }
      appLogo = safeLogo;
    }

    let groupImage = current.groupImage;
    if (typeof body.groupImage === 'string' && body.groupImage.trim()) {
      const safeGroupImg = sanitizeSafeImageUrl(body.groupImage);
      if (!safeGroupImg) {
        res.status(400).json({ error: 'Invalid group image.' });
        return;
      }
      groupImage = safeGroupImg;
    }

    const themePreset = typeof body.themePreset === 'string' ? body.themePreset.slice(0, 24) : current.themePreset;
    const themeMode = body.themeMode === 'dark' || body.themeMode === 'light' ? body.themeMode : current.themeMode;

    const primaryColor = isValidHexColor(body.primaryColor) ? String(body.primaryColor) : current.primaryColor;
    const secondaryColor = isValidHexColor(body.secondaryColor) ? String(body.secondaryColor) : current.secondaryColor;
    const backgroundColor = isValidHexColor(body.backgroundColor) ? String(body.backgroundColor) : current.backgroundColor;
    const chatBubbleColor = isValidHexColor(body.chatBubbleColor) ? String(body.chatBubbleColor) : current.chatBubbleColor;
    const accentColor = isValidHexColor(body.accentColor) ? String(body.accentColor) : current.accentColor;
    const buttonColor = isValidHexColor(body.buttonColor) ? String(body.buttonColor) : current.buttonColor;
    const sidebarColor = isValidHexColor(body.sidebarColor) ? String(body.sidebarColor) : current.sidebarColor;

    const allowRegistration =
      body.allowRegistration !== undefined ? Boolean(body.allowRegistration) : current.allowRegistration;
    const allowMessaging = body.allowMessaging !== undefined ? Boolean(body.allowMessaging) : current.allowMessaging;
    const allowPrivateMessaging =
      body.allowPrivateMessaging !== undefined ? Boolean(body.allowPrivateMessaging) : current.allowPrivateMessaging;
    const allowGroupMessaging =
      body.allowGroupMessaging !== undefined ? Boolean(body.allowGroupMessaging) : current.allowGroupMessaging;
    const allowProfileEdit =
      body.allowProfileEdit !== undefined ? Boolean(body.allowProfileEdit) : current.allowProfileEdit;
    const allowMessageEdit =
      body.allowMessageEdit !== undefined ? Boolean(body.allowMessageEdit) : current.allowMessageEdit;
    const allowMessageDelete =
      body.allowMessageDelete !== undefined ? Boolean(body.allowMessageDelete) : current.allowMessageDelete;
    const allowFileSharing =
      body.allowFileSharing !== undefined ? Boolean(body.allowFileSharing) : current.allowFileSharing;
    const allowEmoji = body.allowEmoji !== undefined ? Boolean(body.allowEmoji) : current.allowEmoji;
    const allowReadReceipts =
      body.allowReadReceipts !== undefined ? Boolean(body.allowReadReceipts) : current.allowReadReceipts;
    const allowTypingIndicator =
      body.allowTypingIndicator !== undefined ? Boolean(body.allowTypingIndicator) : current.allowTypingIndicator;

    const updatedAt = Date.now();
    db.prepare(`
      UPDATE admin_settings
      SET app_name = ?, app_logo = ?, class_name = ?, welcome_message = ?,
          group_name = ?, group_image = ?,
          theme_preset = ?, theme_mode = ?,
          primary_color = ?, secondary_color = ?, background_color = ?,
          chat_bubble_color = ?, accent_color = ?, button_color = ?, sidebar_color = ?,
          allow_registration = ?, allow_messaging = ?, allow_private_messaging = ?, allow_group_messaging = ?,
          allow_profile_edit = ?, allow_message_edit = ?, allow_message_delete = ?,
          allow_file_sharing = ?, allow_emoji = ?, allow_read_receipts = ?, allow_typing_indicator = ?,
          updated_at = ?
      WHERE id = 1
    `).run(
      appName,
      appLogo,
      className,
      welcomeMessage,
      groupName,
      groupImage,
      themePreset,
      themeMode,
      primaryColor,
      secondaryColor,
      backgroundColor,
      chatBubbleColor,
      accentColor,
      buttonColor,
      sidebarColor,
      allowRegistration ? 1 : 0,
      allowMessaging ? 1 : 0,
      allowPrivateMessaging ? 1 : 0,
      allowGroupMessaging ? 1 : 0,
      allowProfileEdit ? 1 : 0,
      allowMessageEdit ? 1 : 0,
      allowMessageDelete ? 1 : 0,
      allowFileSharing ? 1 : 0,
      allowEmoji ? 1 : 0,
      allowReadReceipts ? 1 : 0,
      allowTypingIndicator ? 1 : 0,
      updatedAt
    );

    const updatedSettings = getAppSettings();
    broadcastToAll({
      type: 'settings:updated',
      settings: updatedSettings,
    });

    const isAppearanceUpdate = body.themePreset !== undefined || body.primaryColor !== undefined || body.sidebarColor !== undefined;
    const isPermissionUpdate =
      body.allowPrivateMessaging !== undefined ||
      body.allowGroupMessaging !== undefined ||
      body.allowRegistration !== undefined ||
      body.allowMessaging !== undefined;

    recordAuditLog({
      actorId: req.authContext!.user.id,
      actorEmail: req.authContext!.user.email || getConfiguredAdminEmail(),
      action: isAppearanceUpdate ? 'APPEARANCE_CHANGED' : isPermissionUpdate ? 'PERMISSION_CHANGED' : 'SETTINGS_UPDATED',
      targetType: 'settings',
      targetId: '1',
      details: `Updated configuration (theme=${themePreset}, private=${allowPrivateMessaging}, group=${allowGroupMessaging}).`,
    });

    res.json({ settings: updatedSettings });
  });

  router.get('/admin/audit-logs', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit || 120);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 10), 250) : 120;

    const rows = db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];

    const logs: AuditLogRecord[] = rows.map((r) => ({
      id: String(r.id),
      actorId: String(r.actor_id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      details: String(r.details),
      createdAt: Number(r.created_at),
    }));

    res.json({ logs });
  });

  router.put('/admin/profile', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const ctx = req.authContext!;
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : ctx.user.name;
    const avatarUrl =
      body.avatarUrl === null
        ? null
        : body.avatarUrl !== undefined
          ? sanitizeSafeImageUrl(body.avatarUrl)
          : ctx.user.avatarUrl;

    if (body.avatarUrl && !avatarUrl) {
      res.status(400).json({ error: 'Invalid avatar image format.' });
      return;
    }

    const now = Date.now();
    const existingRow = db.prepare('SELECT id FROM admins WHERE id = ?').get(ctx.user.id);
    if (existingRow) {
      db.prepare('UPDATE admins SET name = ?, avatar_url = ?, updated_at = ? WHERE id = ?').run(
        name,
        avatarUrl,
        now,
        ctx.user.id
      );
    }

    let rotatedToken: string | undefined;
    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      if (getEnvAdminPassword().length > 0) {
        res.status(400).json({
          error: 'Administrator password is managed via the ADMIN_PASSWORD environment secret and cannot be changed here.',
        });
        return;
      }
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = body.newPassword;
      const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
      if (!isValidPassword(newPassword)) {
        res.status(400).json({ error: 'New password must be at least 8 characters.' });
        return;
      }
      if (newPassword !== confirmPassword) {
        res.status(400).json({ error: 'Passwords do not match.' });
        return;
      }
      const adminRow = db.prepare('SELECT password_hash FROM admins WHERE id = ?').get(ctx.user.id) as
        | { password_hash: string }
        | undefined;
      if (!adminRow || !verifyPassword(currentPassword, adminRow.password_hash)) {
        res.status(400).json({ error: 'Current password is incorrect.' });
        return;
      }
      db.prepare('UPDATE admins SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(newPassword),
        now,
        now,
        ctx.user.id
      );
      const prevSess = db
        .prepare('SELECT remember_me FROM sessions WHERE token_hash = ?')
        .get(ctx.tokenHash) as { remember_me: number } | undefined;
      const rememberMe = prevSess ? Boolean(prevSess.remember_me) : true;
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(ctx.user.id);
      const rotated = createSession({ userId: ctx.user.id, role: 'admin', rememberMe });
      setSessionCookie(res, req, rotated.token, rememberMe);
      rotatedToken = rotated.token;
    }

    recordAuditLog({
      actorId: ctx.user.id,
      actorEmail: ctx.user.email || getConfiguredAdminEmail(),
      action: 'UPDATE_ADMIN_PROFILE',
      targetType: 'admin',
      targetId: ctx.user.id,
      details: 'Updated administrator profile.',
    });

    res.json({
      ...(rotatedToken ? { token: rotatedToken } : {}),
      user: {
        ...ctx.user,
        name,
        avatarUrl,
      },
    });
  });

  return router;
}
