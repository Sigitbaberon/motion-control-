// Admin auth: separate scrypt-hashed password, lockout, 6-hour sessions.
// Setup requires proving an existing stored Hubitos account (email + password).
// The owner account (the account used at setup) is protected from disable/delete.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { decryptSecret, getAccountRow, getSetting, logAdmin, setSetting } from "./db.js";

const ADMIN_HASH_KEY = "admin_password_hash";
const ADMIN_LOCK_UNTIL_KEY = "admin_lock_until";
const ADMIN_FAILED_KEY = "admin_failed_attempts";
const ADMIN_OWNER_KEY = "admin_owner_email";

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;
export const ADMIN_SESSION_HOURS = 6;

export function isAdminSetup(): boolean {
  return getSetting(ADMIN_HASH_KEY) !== null;
}

export function getAdminOwnerEmail(): string | null {
  return getSetting(ADMIN_OWNER_KEY);
}

export function isOwnerAccount(email: string): boolean {
  const owner = getAdminOwnerEmail();
  if (owner && owner.toLowerCase() === email.toLowerCase()) return true;
  const row = getAccountRow(email);
  return row?.isOwner === 1;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return "scrypt:" + salt.toString("hex") + ":" + hash.toString("hex");
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  const actual = scryptSync(password, salt, 64);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Setup: prove an existing stored account, then set the admin password. */
export function setupAdmin(email: string, accountPassword: string, adminPassword: string): { ok: boolean; error?: string } {
  if (isAdminSetup()) return { ok: false, error: "Admin sudah diatur. Gunakan change-password." };
  if (!adminPassword || adminPassword.length < 8) return { ok: false, error: "Password admin minimal 8 karakter." };
  const row = getAccountRow(email);
  if (!row) return { ok: false, error: "Akun Hubitos tersebut belum tersimpan di aplikasi." };
  let storedPassword: string | null = null;
  try { storedPassword = decryptSecret(row.passwordEnc); } catch { storedPassword = null; }
  if (!storedPassword || storedPassword !== accountPassword) {
    return { ok: false, error: "Email atau password akun tidak cocok dengan akun yang tersimpan." };
  }
  setSetting(ADMIN_HASH_KEY, hashPassword(adminPassword));
  setSetting(ADMIN_OWNER_KEY, email.toLowerCase());
  setSetting(ADMIN_FAILED_KEY, "0");
  return { ok: true };
}

export function getFailedAttempts(): number {
  return Number(getSetting(ADMIN_FAILED_KEY) ?? "0") || 0;
}

export function getLockUntil(): Date | null {
  const v = getSetting(ADMIN_LOCK_UNTIL_KEY);
  if (!v) return null;
  const d = new Date(v);
  if (d.getTime() <= Date.now()) return null;
  return d;
}

function recordFailedAttempt(ip: string | null): void {
  const n = getFailedAttempts() + 1;
  setSetting(ADMIN_FAILED_KEY, String(n));
  logAdmin("admin.login.failed", null, "Percobaan gagal ke-" + n, ip);
  if (n >= MAX_FAILED_ATTEMPTS) {
    const until = new Date(Date.now() + LOCK_MINUTES * 60_000);
    setSetting(ADMIN_LOCK_UNTIL_KEY, until.toISOString());
    logAdmin("admin.locked", null, "Terkunci " + LOCK_MINUTES + " menit setelah " + MAX_FAILED_ATTEMPTS + " percobaan gagal", ip);
  }
}

export function verifyAdminLogin(password: string, ip: string | null): { ok: boolean; error?: string; lockedUntil?: string } {
  const locked = getLockUntil();
  if (locked) return { ok: false, error: "Admin terkunci sampai " + locked.toISOString() + ". Coba lagi nanti.", lockedUntil: locked.toISOString() };
  const stored = getSetting(ADMIN_HASH_KEY);
  if (!stored) return { ok: false, error: "Admin belum diatur. Jalankan setup terlebih dahulu." };
  if (!verifyPassword(password, stored)) {
    recordFailedAttempt(ip);
    const remaining = MAX_FAILED_ATTEMPTS - getFailedAttempts();
    return { ok: false, error: remaining > 0 ? "Password admin salah. Sisa percobaan: " + remaining + "." : "Password admin salah. Admin terkunci " + LOCK_MINUTES + " menit." };
  }
  // Success: clear the counter, with a small delay to slow brute force.
  setSetting(ADMIN_FAILED_KEY, "0");
  return { ok: true };
}

export function changeAdminPassword(currentPassword: string, newPassword: string): { ok: boolean; error?: string } {
  const stored = getSetting(ADMIN_HASH_KEY);
  if (!stored) return { ok: false, error: "Admin belum diatur." };
  if (!verifyPassword(currentPassword, stored)) return { ok: false, error: "Password admin saat ini salah." };
  if (!newPassword || newPassword.length < 8) return { ok: false, error: "Password baru minimal 8 karakter." };
  setSetting(ADMIN_HASH_KEY, hashPassword(newPassword));
  return { ok: true };
}

/** Small progressive delay (ms) applied on failed logins to slow brute force. */
export function failedLoginDelayMs(): number {
  return Math.min(2000, 250 * getFailedAttempts());
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
