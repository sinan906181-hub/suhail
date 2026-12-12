import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { db, RESOLVED_DB_PATH, UPLOADS_DIR } from './db.ts';

function formatTimestamp(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function runBackup(): void {
  const customOutDir = process.argv[2]?.trim();
  const defaultOutDir = path.join(path.dirname(RESOLVED_DB_PATH), 'backups');
  const outDir = path.resolve(customOutDir || defaultOutDir);

  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const stamp = formatTimestamp();
  const dbDest = path.join(outDir, `magic-chat-${stamp}.db`);
  const escapedDest = dbDest.replace(/'/g, "''");

  db.exec(`VACUUM INTO '${escapedDest}'`);

  let copiedFiles = 0;
  if (fs.existsSync(UPLOADS_DIR)) {
    const entries = fs.readdirSync(UPLOADS_DIR);
    if (entries.length > 0) {
      const uploadsDest = path.join(outDir, `uploads-${stamp}`);
      fs.cpSync(UPLOADS_DIR, uploadsDest, { recursive: true });
      copiedFiles = entries.length;
    }
  }

  console.log(`Database backup created: ${dbDest}`);
  console.log(`Uploaded attachments backed up: ${copiedFiles} file(s)`);
}

runBackup();
