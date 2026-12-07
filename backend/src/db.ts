// SQLite storage (node:sqlite / DatabaseSync - no native deps).
// Layout: <backend>/data/motion-control.db, uploads under <backend>/uploads,
// results under <backend>/hasil_output/hasil_<run_id>.mp4
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AccountRow, AdminLog, AdminSession, BillingSnapshot, Character, JobRow, Upload, WebSession } from "./types.js";

export const BACKEND_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
export const DATA_DIR = join(BACKEND_DIR, "data");
export const UPLOAD_DIR = join(BACKEND_DIR, "uploads");
export const RESULT_DIR = join(BACKEND_DIR, "hasil_output");
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOAD_DIR, { recursive: true });
mkdirSync(RESULT_DIR, { recursive: true });

const DB_PATH = join(DATA_DIR, "motion-control.db");
export const db = new DatabaseSync(DB_PATH);

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  email TEXT PRIMARY KEY,
  password_enc TEXT NOT NULL,
  access_token_enc TEXT,
  refresh_token_enc TEXT,
  display_name TEXT,
  balance REAL,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_owner INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'swap-person',
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  quote_credits REAL,
  cost_credits REAL,
  run_id TEXT,
  result_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  account_email TEXT,
  name TEXT NOT NULL,
  photo_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_email TEXT NOT NULL,
  balance REAL,
  credits_used REAL,
  raw_json TEXT,
  snapshot_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_ip TEXT
);
CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Tiket pendaftaran dari VerifyEmailRegistration. Tiket ini WAJIB dipakai
-- RegisterWithEmail sebagai registrationTicket; kode verifikasi saja tidak
-- cukup. Disimpan terenkripsi, hanya di server, dan dihapus setelah dipakai.
CREATE TABLE IF NOT EXISTS pending_registrations (
  email TEXT PRIMARY KEY,
  ticket_enc TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_account ON jobs(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);
CREATE INDEX IF NOT EXISTS idx_uploads_account ON uploads(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);
`);

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix = ""): string {
  return prefix + Date.now().toString(36) + randomBytes(8).toString("hex");
}

// ---------------------------------------------------------------------------
// Reversible encryption for stored Hubitos credentials/tokens.
// The key lives ONLY on this server: env MOTION_CONTROL_SECRET (32-byte hex /
// base64 / utf8) or a generated file at data/secret.key (created once, never
// committed, never sent anywhere). Passwords/tokens are never logged or
// returned to the browser.
// ---------------------------------------------------------------------------
function loadEncryptionKey(): Buffer {
  const env = process.env.MOTION_CONTROL_SECRET;
  if (env) {
    const buf = /^[0-9a-fA-F]{64}$/.test(env)
      ? Buffer.from(env, "hex")
      : Buffer.from(env, "utf8");
    if (buf.length >= 32) return buf.subarray(0, 32);
    const padded = Buffer.alloc(32);
    buf.copy(padded);
    return padded;
  }
  const keyPath = join(DATA_DIR, "secret.key");
  if (existsSync(keyPath)) return readFileSync(keyPath);
  const key = randomBytes(32);
  writeFileSync(keyPath, key, { mode: 0o600 });
  return key;
}
const ENC_KEY = loadEncryptionKey();

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptSecret(enc: string): string {
  const buf = Buffer.from(enc, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", ENC_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Settings helpers
// ---------------------------------------------------------------------------
export function getSetting(key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? row.value : null;
}
export function setSetting(key: string, value: string): void {
  db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
export function deleteSetting(key: string): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(key);
}

// ---------------------------------------------------------------------------
// Pending registration tickets (Verify -> Register)
// ---------------------------------------------------------------------------
export function saveRegistrationTicket(email: string, ticket: string): void {
  db.prepare(
    "INSERT INTO pending_registrations(email, ticket_enc, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET ticket_enc = excluded.ticket_enc, created_at = excluded.created_at",
  ).run(email, encryptSecret(ticket), nowIso());
}
export function getRegistrationTicket(email: string): string | null {
  const row = db.prepare("SELECT ticket_enc FROM pending_registrations WHERE email = ?").get(email) as { ticket_enc: string } | undefined;
  if (!row) return null;
  try { return decryptSecret(row.ticket_enc); } catch { return null; }
}
export function deleteRegistrationTicket(email: string): void {
  db.prepare("DELETE FROM pending_registrations WHERE email = ?").run(email);
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
export function getAccountRow(email: string): AccountRow | undefined {
  return db.prepare("SELECT * FROM accounts WHERE email = ?").get(email.toLowerCase()) as AccountRow | undefined;
}
export function listAccountRows(): AccountRow[] {
  return db.prepare("SELECT * FROM accounts ORDER BY created_at ASC").all() as unknown as AccountRow[];
}
export function upsertAccount(row: Partial<AccountRow> & { email: string }): void {
  const existing = getAccountRow(row.email);
  const now = nowIso();
  if (existing) {
    db.prepare("UPDATE accounts SET password_enc = COALESCE(?, password_enc), access_token_enc = COALESCE(?, access_token_enc), refresh_token_enc = COALESCE(?, refresh_token_enc), display_name = COALESCE(?, display_name), balance = COALESCE(?, balance), is_active = COALESCE(?, is_active), is_owner = COALESCE(?, is_owner), last_login_at = COALESCE(?, last_login_at), updated_at = ? WHERE email = ?").run(
      row.passwordEnc ?? null, row.accessTokenEnc ?? null, row.refreshTokenEnc ?? null,
      row.displayName ?? null, row.balance ?? null, row.isActive ?? null, row.isOwner ?? null,
      row.lastLoginAt ?? null, now, row.email.toLowerCase());
  } else {
    db.prepare("INSERT INTO accounts (email, password_enc, access_token_enc, refresh_token_enc, display_name, balance, is_active, is_owner, created_at, updated_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      row.email.toLowerCase(), row.passwordEnc ?? "", row.accessTokenEnc ?? null, row.refreshTokenEnc ?? null,
      row.displayName ?? null, row.balance ?? null, row.isActive ?? 1, row.isOwner ?? 0, now, now, row.lastLoginAt ?? null);
  }
}
export function deleteAccount(email: string): void {
  const lower = email.toLowerCase();
  db.prepare("DELETE FROM web_sessions WHERE account_email = ?").run(lower);
  db.prepare("DELETE FROM accounts WHERE email = ?").run(lower);
}
export function setAccountActive(email: string, active: boolean): void {
  db.prepare("UPDATE accounts SET is_active = ?, updated_at = ? WHERE email = ?").run(active ? 1 : 0, nowIso(), email.toLowerCase());
}
export function setAccountBalance(email: string, balance: number | null): void {
  db.prepare("UPDATE accounts SET balance = ?, updated_at = ? WHERE email = ?").run(balance, nowIso(), email.toLowerCase());
}

// ---------------------------------------------------------------------------
// Web sessions (HttpOnly cookie)
// ---------------------------------------------------------------------------
export function createWebSession(email: string, hours = 24 * 7): WebSession {
  const id = newId("ws_");
  const now = new Date();
  const expires = new Date(now.getTime() + hours * 3600_000);
  db.prepare("INSERT INTO web_sessions(id, account_email, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    id, email.toLowerCase(), now.toISOString(), expires.toISOString());
  return { id, accountEmail: email.toLowerCase(), createdAt: now.toISOString(), expiresAt: expires.toISOString() };
}
export function getWebSession(id: string): WebSession | undefined {
  const row = db.prepare("SELECT * FROM web_sessions WHERE id = ?").get(id) as WebSession | undefined;
  if (!row) return undefined;
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    db.prepare("DELETE FROM web_sessions WHERE id = ?").run(id);
    return undefined;
  }
  return row;
}
export function deleteWebSession(id: string): void {
  db.prepare("DELETE FROM web_sessions WHERE id = ?").run(id);
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------
export function insertJob(row: JobRow): void {
  db.prepare("INSERT INTO jobs (id, account_email, filename, kind, status, progress, quote_credits, cost_credits, run_id, result_path, error, created_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    row.id, row.accountEmail, row.filename, row.kind, row.status, row.progress, row.quoteCredits, row.costCredits,
    row.runId, row.resultPath, row.error, row.createdAt, row.updatedAt, row.finishedAt);
}
export function getJobRow(id: string): JobRow | undefined {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}
export function listJobRows(accountEmail?: string, limit = 100): JobRow[] {
  if (accountEmail) {
    return db.prepare("SELECT * FROM jobs WHERE account_email = ? ORDER BY created_at DESC LIMIT ?").all(accountEmail.toLowerCase(), limit) as unknown as JobRow[];
  }
  return db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as JobRow[];
}
export function updateJob(id: string, patch: Partial<JobRow>): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === "id") continue;
    fields.push(k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()) + " = ?");
    values.push(v as string | number | null);
  }
  fields.push("updated_at = ?");
  values.push(nowIso());
  db.prepare("UPDATE jobs SET " + fields.join(", ") + " WHERE id = ?").run(...values, id);
}
export function deleteJob(id: string): void {
  db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
}

// ---------------------------------------------------------------------------
// Characters / uploads / billing snapshots / admin
// ---------------------------------------------------------------------------
export function listCharacters(accountEmail?: string): Character[] {
  if (accountEmail) {
    return db.prepare("SELECT * FROM characters WHERE account_email = ? ORDER BY created_at DESC").all(accountEmail.toLowerCase()) as unknown as Character[];
  }
  return db.prepare("SELECT * FROM characters ORDER BY created_at DESC").all() as unknown as Character[];
}
export function getCharacter(id: string): Character | undefined {
  return db.prepare("SELECT * FROM characters WHERE id = ?").get(id) as Character | undefined;
}
export function insertCharacter(c: Character): void {
  db.prepare("INSERT INTO characters(id, account_email, name, photo_path, created_at) VALUES (?, ?, ?, ?, ?)").run(
    c.id, c.accountEmail, c.name, c.photoPath, c.createdAt);
}
export function updateCharacter(id: string, name: string): void {
  db.prepare("UPDATE characters SET name = ? WHERE id = ?").run(name, id);
}
export function deleteCharacter(id: string): void {
  db.prepare("DELETE FROM characters WHERE id = ?").run(id);
}

export function insertUpload(u: Upload): void {
  db.prepare("INSERT INTO uploads(id, account_email, kind, filename, original_name, path, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    u.id, u.accountEmail, u.kind, u.filename, u.originalName, u.path, u.size, u.mime, u.createdAt);
}
export function getUpload(id: string): Upload | undefined {
  return db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as Upload | undefined;
}
export function listUploads(accountEmail: string): Upload[] {
  return db.prepare("SELECT * FROM uploads WHERE account_email = ? ORDER BY created_at DESC").all(accountEmail.toLowerCase()) as unknown as Upload[];
}
export function deleteUploadsForAccount(accountEmail: string): Upload[] {
  const rows = listUploads(accountEmail);
  db.prepare("DELETE FROM uploads WHERE account_email = ?").run(accountEmail.toLowerCase());
  return rows;
}

export function insertBillingSnapshot(accountEmail: string, balance: number | null, creditsUsed: number | null, raw: unknown): void {
  db.prepare("INSERT INTO billing_snapshots(account_email, balance, credits_used, raw_json, snapshot_at) VALUES (?, ?, ?, ?, ?)").run(
    accountEmail.toLowerCase(), balance, creditsUsed, raw ? JSON.stringify(raw) : null, nowIso());
}
export function latestBillingSnapshot(accountEmail: string): BillingSnapshot | undefined {
  return db.prepare("SELECT * FROM billing_snapshots WHERE account_email = ? ORDER BY snapshot_at DESC LIMIT 1").get(accountEmail.toLowerCase()) as BillingSnapshot | undefined;
}

export function createAdminSession(ip: string | null, hours = 6): AdminSession {
  const id = newId("adm_");
  const now = new Date();
  const expires = new Date(now.getTime() + hours * 3600_000);
  db.prepare("INSERT INTO admin_sessions(id, created_at, expires_at, last_ip) VALUES (?, ?, ?, ?)").run(
    id, now.toISOString(), expires.toISOString(), ip);
  return { id, createdAt: now.toISOString(), expiresAt: expires.toISOString(), lastIp: ip };
}
export function getAdminSession(id: string): AdminSession | undefined {
  const row = db.prepare("SELECT * FROM admin_sessions WHERE id = ?").get(id) as AdminSession | undefined;
  if (!row) return undefined;
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    db.prepare("DELETE FROM admin_sessions WHERE id = ?").run(id);
    return undefined;
  }
  return row;
}
export function deleteAdminSession(id: string): void {
  db.prepare("DELETE FROM admin_sessions WHERE id = ?").run(id);
}
export function deleteOtherAdminSessions(keepId: string): number {
  const r = db.prepare("DELETE FROM admin_sessions WHERE id != ?").run(keepId);
  return Number(r.changes);
}
export function listAdminSessions(): AdminSession[] {
  return db.prepare("SELECT * FROM admin_sessions ORDER BY created_at DESC").all() as unknown as AdminSession[];
}

export function logAdmin(action: string, target: string | null, detail: string | null, ip: string | null): void {
  db.prepare("INSERT INTO admin_logs(action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)").run(action, target, detail, ip, nowIso());
}
export function listAdminLogs(limit = 200): AdminLog[] {
  return db.prepare("SELECT * FROM admin_logs ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as AdminLog[];
}
export function countFailedAdminLogins(sinceIso: string): number {
  const row = db.prepare("SELECT COUNT(*) AS c FROM admin_logs WHERE action = 'admin.login.failed' AND created_at >= ?").get(sinceIso) as { c: number };
  return row.c;
}
