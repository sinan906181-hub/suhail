import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { AppSettings, AuditLogRecord, ThemeMode, ThemePresetKey } from '../src/types.ts';
import { generateId } from './security.ts';

export const CLASS_GROUP_ID = 'class_group_main';

const MODULE_DIR =
  typeof import.meta.dirname === 'string'
    ? import.meta.dirname
    : typeof import.meta.url === 'string' && import.meta.url
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd();

function findBundledSeedPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'data', 'magic-chat.db'),
    path.resolve(MODULE_DIR, '..', 'data', 'magic-chat.db'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
      return candidate;
    }
  }
  return null;
}

function resolveWritableDbPath(): { dbPath: string; persistentConfigured: boolean; ephemeral: boolean } {
  const customDbPath = (process.env.DATABASE_PATH || '').trim();
  const bundledSeed = findBundledSeedPath();

  if (customDbPath) {
    try {
      const resolvedCustom = path.resolve(customDbPath);
      const customDir = path.dirname(resolvedCustom);
      if (!fs.existsSync(customDir)) {
        fs.mkdirSync(customDir, { recursive: true });
      }
      const needsSeed = !fs.existsSync(resolvedCustom) || fs.statSync(resolvedCustom).size === 0;
      if (needsSeed && bundledSeed && path.resolve(bundledSeed) !== resolvedCustom) {
        fs.copyFileSync(bundledSeed, resolvedCustom);
      }
      fs.accessSync(customDir, fs.constants.W_OK);
      if (fs.existsSync(resolvedCustom)) {
        fs.accessSync(resolvedCustom, fs.constants.W_OK);
        const fd = fs.openSync(resolvedCustom, 'r+');
        fs.closeSync(fd);
      }
      return { dbPath: resolvedCustom, persistentConfigured: true, ephemeral: false };
    } catch (err) {
      console.error('Configured DATABASE_PATH is not writable:', err);
      throw err;
    }
  }

  const cwdDir = path.resolve(process.cwd(), 'data');
  const modDir = path.resolve(MODULE_DIR, '..', 'data');
  const bundledDir =
    fs.existsSync(path.join(cwdDir, 'magic-chat.db')) || !fs.existsSync(path.join(modDir, 'magic-chat.db'))
      ? cwdDir
      : modDir;
  const bundledDb = path.join(bundledDir, 'magic-chat.db');

  let bundledWritable = false;
  try {
    if (!fs.existsSync(bundledDir)) {
      fs.mkdirSync(bundledDir, { recursive: true });
    }
    fs.accessSync(bundledDir, fs.constants.W_OK);
    if (fs.existsSync(bundledDb)) {
      fs.accessSync(bundledDb, fs.constants.W_OK);
      const fd = fs.openSync(bundledDb, 'r+');
      fs.closeSync(fd);
    }
    bundledWritable = true;
  } catch {
    bundledWritable = false;
  }

  if (bundledWritable) {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[MAGIC CHAT] DATABASE_PATH is not set. Using local data/magic-chat.db; mount a persistent disk and set DATABASE_PATH so accounts and messages survive redeployments.'
      );
    }
    return { dbPath: bundledDb, persistentConfigured: false, ephemeral: false };
  }

  const runtimeDir = path.join(os.tmpdir(), 'magic-chat-data');
  if (!fs.existsSync(runtimeDir)) {
    fs.mkdirSync(runtimeDir, { recursive: true });
  }
  const runtimeDb = path.join(runtimeDir, 'magic-chat.db');
  if ((!fs.existsSync(runtimeDb) || fs.statSync(runtimeDb).size === 0) && bundledSeed) {
    fs.copyFileSync(bundledSeed, runtimeDb);
  }
  console.warn(
    '[MAGIC CHAT] Using temporary OS storage for SQLite because data/ is read-only. Set DATABASE_PATH to a persistent volume.'
  );
  return { dbPath: runtimeDb, persistentConfigured: false, ephemeral: true };
}

const resolvedDb = resolveWritableDbPath();

function resolveWritableUploadsDir(dbFilePath: string): { uploadsDir: string; persistentConfigured: boolean } {
  const customUploadsDir = (process.env.UPLOADS_DIR || '').trim();
  const preferredDir = customUploadsDir
    ? path.resolve(customUploadsDir)
    : path.join(path.dirname(dbFilePath), 'uploads');

  try {
    if (!fs.existsSync(preferredDir)) {
      fs.mkdirSync(preferredDir, { recursive: true });
    }
    fs.accessSync(preferredDir, fs.constants.W_OK);
    return {
      uploadsDir: preferredDir,
      persistentConfigured: Boolean(customUploadsDir) || resolvedDb.persistentConfigured,
    };
  } catch (err) {
    if (customUploadsDir) {
      console.error('Configured UPLOADS_DIR is not writable:', err);
      throw err;
    }
    const fallbackDir = path.join(os.tmpdir(), 'magic-chat-uploads');
    if (!fs.existsSync(fallbackDir)) {
      fs.mkdirSync(fallbackDir, { recursive: true });
    }
    return { uploadsDir: fallbackDir, persistentConfigured: false };
  }
}

const resolvedUploads = resolveWritableUploadsDir(resolvedDb.dbPath);
export const RESOLVED_DB_PATH = resolvedDb.dbPath;
export const UPLOADS_DIR = resolvedUploads.uploadsDir;
export const db = new DatabaseSync(resolvedDb.dbPath);

export function getDbHealth(): {
  ok: boolean;
  hasAdmin: boolean;
  studentCount: number;
  persistentDb: boolean;
  persistentUploads: boolean;
  migrationsApplied: number;
  statelessSessions: boolean;
} {
  const adminRow = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get() as { cnt: number };
  const studentRow = db.prepare('SELECT COUNT(*) AS cnt FROM students').get() as { cnt: number };
  const migRow = db.prepare('SELECT COUNT(*) AS cnt FROM schema_migrations').get() as { cnt: number };
  return {
    ok: true,
    hasAdmin: adminRow.cnt > 0,
    studentCount: Number(studentRow.cnt),
    persistentDb: resolvedDb.persistentConfigured,
    persistentUploads: resolvedUploads.persistentConfigured,
    migrationsApplied: Number(migRow.cnt),
    statelessSessions: Boolean((process.env.SESSION_SECRET || '').trim()),
  };
}

db.exec(`
  PRAGMA journal_mode = DELETE;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_url TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    admission_number TEXT NOT NULL,
    admission_number_lower TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    username_lower TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    avatar_url TEXT,
    bio TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'restricted', 'disabled', 'pending')),
    can_message INTEGER NOT NULL DEFAULT 1,
    in_class_group INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER,
    last_login_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'student')),
    remember_me INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    participant1_id TEXT NOT NULL,
    participant2_id TEXT NOT NULL,
    last_message_id TEXT,
    last_message_preview TEXT,
    last_message_at INTEGER,
    last_message_sender_id TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE(participant1_id, participant2_id)
  );

  CREATE INDEX IF NOT EXISTS idx_conversations_p1 ON conversations(participant1_id, last_message_at DESC);
  CREATE INDEX IF NOT EXISTS idx_conversations_p2 ON conversations(participant2_id, last_message_at DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_role TEXT NOT NULL DEFAULT 'student',
    receiver_id TEXT NOT NULL,
    content TEXT NOT NULL,
    reply_to_id TEXT,
    attachment_name TEXT,
    attachment_type TEXT,
    attachment_data TEXT,
    reactions_json TEXT NOT NULL DEFAULT '{}',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    edited_at INTEGER,
    status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'delivered', 'read')),
    read_at INTEGER,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_by TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_receiver_unread ON messages(receiver_id, status, is_deleted);

  CREATE TABLE IF NOT EXISTS group_reads (
    user_id TEXT PRIMARY KEY,
    last_read_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    target_scope TEXT NOT NULL DEFAULT 'all' CHECK (target_scope IN ('all', 'selected')),
    target_student_ids_json TEXT NOT NULL DEFAULT '[]',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_announcements_time ON announcements(is_pinned DESC, created_at DESC);

  CREATE TABLE IF NOT EXISTS admin_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    app_name TEXT NOT NULL DEFAULT 'MAGIC CHAT',
    app_logo TEXT NOT NULL DEFAULT '/src/assets/images/magic_chat_emblem_1796896113625.jpg',
    class_name TEXT NOT NULL DEFAULT 'Classroom 10-A',
    welcome_message TEXT NOT NULL DEFAULT 'Private Classroom Communication',
    group_name TEXT NOT NULL DEFAULT 'Class Group',
    group_image TEXT NOT NULL DEFAULT '/src/assets/images/magic_chat_emblem_1796896113625.jpg',
    theme_preset TEXT NOT NULL DEFAULT 'blue',
    theme_mode TEXT NOT NULL DEFAULT 'light',
    primary_color TEXT NOT NULL DEFAULT '#2563EB',
    secondary_color TEXT NOT NULL DEFAULT '#EEF2FF',
    background_color TEXT NOT NULL DEFAULT '#F8FAFC',
    chat_bubble_color TEXT NOT NULL DEFAULT '#2563EB',
    accent_color TEXT NOT NULL DEFAULT '#4F46E5',
    button_color TEXT NOT NULL DEFAULT '#2563EB',
    sidebar_color TEXT NOT NULL DEFAULT '#FFFFFF',
    allow_registration INTEGER NOT NULL DEFAULT 0,
    allow_messaging INTEGER NOT NULL DEFAULT 1,
    allow_private_messaging INTEGER NOT NULL DEFAULT 1,
    allow_group_messaging INTEGER NOT NULL DEFAULT 1,
    allow_profile_edit INTEGER NOT NULL DEFAULT 1,
    allow_message_edit INTEGER NOT NULL DEFAULT 1,
    allow_message_delete INTEGER NOT NULL DEFAULT 1,
    allow_file_sharing INTEGER NOT NULL DEFAULT 0,
    allow_emoji INTEGER NOT NULL DEFAULT 1,
    allow_read_receipts INTEGER NOT NULL DEFAULT 1,
    allow_typing_indicator INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS revoked_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
`);

function getExistingColumns(tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
  return new Set(rows.map((r) => String(r.name)));
}

function ensureColumn(tableName: string, columnName: string, definitionSql: string): void {
  const cols = getExistingColumns(tableName);
  if (!cols.has(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql}`);
  }
}

function createPreMigrationBackup(tag: string): void {
  try {
    if (!fs.existsSync(RESOLVED_DB_PATH) || fs.statSync(RESOLVED_DB_PATH).size === 0) return;
    const backupDir = resolvedDb.persistentConfigured
      ? path.join(path.dirname(RESOLVED_DB_PATH), 'backups')
      : path.join(os.tmpdir(), 'magic-chat-backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const backupFile = path.join(backupDir, `pre-migration-${tag}-${Date.now()}.db`);
    const escaped = backupFile.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } catch (err) {
    console.warn('[MAGIC CHAT] Pre-migration snapshot skipped:', err);
  }
}

interface DbMigration {
  version: string;
  apply: () => void;
}

const MIGRATIONS: DbMigration[] = [
  {
    version: '001_initial_schema',
    apply: () => {
      // Baseline tables ensured above
    },
  },
  {
    version: '002_additive_column_guards',
    apply: () => {
      ensureColumn('students', 'bio', "TEXT NOT NULL DEFAULT ''");
      ensureColumn('students', 'can_message', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('students', 'in_class_group', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('students', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('students', 'last_seen_at', 'INTEGER');
      ensureColumn('students', 'last_login_at', 'INTEGER');

      ensureColumn('messages', 'sender_role', "TEXT NOT NULL DEFAULT 'student'");
      ensureColumn('messages', 'reply_to_id', 'TEXT');
      ensureColumn('messages', 'attachment_name', 'TEXT');
      ensureColumn('messages', 'attachment_type', 'TEXT');
      ensureColumn('messages', 'attachment_data', 'TEXT');
      ensureColumn('messages', 'reactions_json', "TEXT NOT NULL DEFAULT '{}'");
      ensureColumn('messages', 'is_pinned', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('messages', 'edited_at', 'INTEGER');
      ensureColumn('messages', 'read_at', 'INTEGER');
      ensureColumn('messages', 'deleted_by', 'TEXT');

      ensureColumn('admin_settings', 'allow_private_messaging', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_group_messaging', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_profile_edit', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_message_edit', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_message_delete', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_file_sharing', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('admin_settings', 'allow_emoji', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_read_receipts', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admin_settings', 'allow_typing_indicator', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    version: '003_session_revocation_and_password_ts',
    apply: () => {
      ensureColumn('admins', 'password_changed_at', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('students', 'password_changed_at', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
];

function runMigrations(): void {
  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[];
  const applied = new Set(appliedRows.map((r) => r.version));
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version));

  if (pending.length === 0) return;

  const hasExistingData =
    ((db.prepare('SELECT COUNT(*) AS cnt FROM admins').get() as { cnt: number }).cnt || 0) > 0 ||
    ((db.prepare('SELECT COUNT(*) AS cnt FROM students').get() as { cnt: number }).cnt || 0) > 0;

  if (hasExistingData) {
    createPreMigrationBackup(pending[0].version);
  }

  for (const migration of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.apply();
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        Date.now()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

runMigrations();

// Ensure Class Group virtual conversation record exists
const groupConv = db.prepare('SELECT id FROM conversations WHERE id = ?').get(CLASS_GROUP_ID);
if (!groupConv) {
  db.prepare(`
    INSERT INTO conversations (id, participant1_id, participant2_id, created_at)
    VALUES (?, 'class_group', 'all', ?)
  `).run(CLASS_GROUP_ID, Date.now());
}

const settingsExist = db.prepare('SELECT id FROM admin_settings WHERE id = 1').get();
if (!settingsExist) {
  db.prepare(`
    INSERT INTO admin_settings (id, updated_at)
    VALUES (1, ?)
  `).run(Date.now());
}

export function getAppSettings(): AppSettings {
  const row = db.prepare('SELECT * FROM admin_settings WHERE id = 1').get() as Record<string, unknown>;
  return {
    appName: String(row.app_name),
    appLogo: String(row.app_logo),
    className: String(row.class_name),
    welcomeMessage: String(row.welcome_message),
    groupName: String(row.group_name),
    groupImage: String(row.group_image),
    themePreset: String(row.theme_preset) as ThemePresetKey,
    themeMode: String(row.theme_mode) as ThemeMode,
    primaryColor: String(row.primary_color),
    secondaryColor: String(row.secondary_color),
    backgroundColor: String(row.background_color),
    chatBubbleColor: String(row.chat_bubble_color),
    accentColor: String(row.accent_color),
    buttonColor: String(row.button_color),
    sidebarColor: String(row.sidebar_color),
    allowRegistration: Boolean(row.allow_registration),
    allowMessaging: Boolean(row.allow_messaging),
    allowPrivateMessaging: Boolean(row.allow_private_messaging),
    allowGroupMessaging: Boolean(row.allow_group_messaging),
    allowProfileEdit: Boolean(row.allow_profile_edit),
    allowMessageEdit: Boolean(row.allow_message_edit),
    allowMessageDelete: Boolean(row.allow_message_delete),
    allowFileSharing: Boolean(row.allow_file_sharing),
    allowEmoji: Boolean(row.allow_emoji),
    allowReadReceipts: Boolean(row.allow_read_receipts),
    allowTypingIndicator: Boolean(row.allow_typing_indicator),
    updatedAt: Number(row.updated_at),
  };
}

export function makeConversationId(studentA: string, studentB: string): {
  id: string;
  p1: string;
  p2: string;
} {
  const [p1, p2] = [studentA, studentB].sort();
  return {
    id: `conv_${p1}_${p2}`,
    p1,
    p2,
  };
}

export function recordAuditLog(params: {
  actorId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  details: string;
}): AuditLogRecord {
  const id = generateId('log');
  const createdAt = Date.now();
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, action, target_type, target_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.actorId,
    params.actorEmail,
    params.action,
    params.targetType,
    params.targetId ?? null,
    params.details,
    createdAt
  );
  return {
    id,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId ?? null,
    details: params.details,
    createdAt,
  };
}

export function cleanupExpiredSessions(): void {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM revoked_sessions WHERE expires_at <= ?').run(now);
}
