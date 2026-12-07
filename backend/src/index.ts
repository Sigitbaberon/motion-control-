// Motion Control backend — Express + TypeScript + SQLite.
// Port 8000. JSON APIs under /api. Auth via HttpOnly cookies:
//   mc_session  — regular web session (one Hubitos account at a time)
//   mc_admin    — separate admin session (max 6 hours)
// Tokens and passwords are NEVER returned in any response.
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import multer from "multer";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  BACKEND_DIR, RESULT_DIR, UPLOAD_DIR, createAdminSession, createWebSession, deleteAccount as dbDeleteAccount,
  deleteAdminSession, deleteCharacter as dbDeleteCharacter, deleteJob as dbDeleteJob,
  deleteOtherAdminSessions, deleteRegistrationTicket, deleteUploadsForAccount, deleteWebSession, getAccountRow, getAdminSession,
  getCharacter, getJobRow, getRegistrationTicket, getUpload, getWebSession, insertBillingSnapshot, insertCharacter, insertJob,
  insertUpload, latestBillingSnapshot, listAccountRows, listAdminLogs, listAdminSessions, listCharacters,
  listJobRows, listUploads, logAdmin, countFailedAdminLogins, newId, nowIso, saveRegistrationTicket, setAccountActive, setAccountBalance,
  updateCharacter, updateJob, upsertAccount, encryptSecret, decryptSecret, getSetting,
} from "./db.js";
import { HubitosClient, HubitosError, VIDEO_TOOL_KIND_SWAP_PERSON } from "./hubitos.js";
import {
  ADMIN_SESSION_HOURS, changeAdminPassword, failedLoginDelayMs, getAdminOwnerEmail, getFailedAttempts,
  getLockUntil, isAdminSetup, isOwnerAccount, setupAdmin, sleep, verifyAdminLogin,
} from "./admin.js";
import { toPublicAccount, toPublicJob, type Account, type Job } from "./types.js";

const PORT = Number(process.env.PORT ?? 8000);
const app = express();
app.set("trust proxy", true);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());

const SESSION_COOKIE = "mc_session";
const ADMIN_COOKIE = "mc_admin";
const isProd = process.env.NODE_ENV === "production";

function cookieOpts(maxAgeMs: number): { httpOnly: boolean; sameSite: "lax"; secure: boolean; path: string; maxAge: number } {
  return { httpOnly: true, sameSite: "lax", secure: isProd, path: "/", maxAge: maxAgeMs };
}
function clientIp(req: Request): string | null {
  const f = req.headers["x-forwarded-for"];
  if (typeof f === "string") return f.split(",")[0].trim();
  return req.ip ?? null;
}
function param(req: Request, name: string): string {
  const v = req.params[name];
  return Array.isArray(v) ? v[0] : v;
}
function asyncHandler(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
}
function badRequest(res: Response, msg: string): void { res.status(400).json({ error: msg }); }
function notFound(res: Response, msg = "Tidak ditemukan"): void { res.status(404).json({ error: msg }); }
function hubitosErrorMessage(e: unknown): string {
  return e instanceof HubitosError ? e.message : e instanceof Error ? e.message : "Terjadi kesalahan";
}

interface AuthedRequest extends Request {
  accountEmail?: string;
  adminSessionId?: string;
}

function requireUser(req: AuthedRequest, res: Response, next: NextFunction): void {
  const sid = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (!sid) { res.status(401).json({ error: "Belum login" }); return; }
  const session = getWebSession(sid);
  if (!session) { res.status(401).json({ error: "Sesi tidak valid atau sudah berakhir" }); return; }
  const account = getAccountRow(session.accountEmail);
  if (!account || account.isActive !== 1) { res.status(401).json({ error: "Akun tidak aktif" }); return; }
  req.accountEmail = session.accountEmail;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const sid = req.cookies?.[ADMIN_COOKIE] as string | undefined;
  if (!sid) { res.status(401).json({ error: "Belum login admin" }); return; }
  const session = getAdminSession(sid);
  if (!session) { res.status(401).json({ error: "Sesi admin tidak valid atau sudah berakhir" }); return; }
  req.adminSessionId = sid;
  next();
}

function publicAccount(email: string): Account | null {
  const row = getAccountRow(email);
  return row ? toPublicAccount(row) : null;
}

// Multer: local disk storage under <backend>/uploads
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => { mkdirSync(UPLOAD_DIR, { recursive: true }); cb(null, UPLOAD_DIR); },
  filename: (_req, file, cb) => cb(null, newId() + extname(file.originalname || "")),
});
const upload = multer({ storage, limits: { fileSize: 1024 * 1024 * 1024 } }); // 1 GB max

function extractFileId(result: Record<string, unknown>): string | null {
  const file = result.file as Record<string, unknown> | undefined;
  const v = result.fileId ?? result.id ?? result.uploadId ?? result.key ?? file?.id ?? file?.fileId;
  return typeof v === "string" ? v : null;
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
app.get("/api/health", (_req, res) => { res.json({ ok: true, time: nowIso() }); });

// ---------------------------------------------------------------------------
// Auth (Hubitos accounts, stored server-side only)
// ---------------------------------------------------------------------------
app.post("/api/auth/register-start", asyncHandler(async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  if (!email.includes("@")) { badRequest(res, "Email tidak valid"); return; }
  const client = new HubitosClient(email);
  await client.startEmailRegistration(email);
  res.json({ ok: true, email });
}));

app.post("/api/auth/register-verify", asyncHandler(async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const code = String(req.body?.code ?? "").trim();
  if (!email.includes("@") || !code) { badRequest(res, "Email dan kode verifikasi wajib diisi"); return; }
  const client = new HubitosClient(email);
  const data = await client.verifyEmailRegistration(email, code);
  // Tiket pendaftaran dikembalikan VerifyEmailRegistration dan WAJIB dipakai
  // RegisterWithEmail sebagai registrationTicket. Simpan terenkripsi di server,
  // jangan pernah kirim tiketnya ke browser.
  const ticket = findNestedString(data, ["registrationTicket", "registration_ticket", "ticket"]);
  if (ticket) saveRegistrationTicket(email, ticket);
  res.json({ ok: true, email, verified: true });
}));

function findNestedString(obj: unknown, keys: string[]): string | null {
  if (typeof obj !== "object" || obj === null) return null;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  for (const v of Object.values(rec)) {
    const found = findNestedString(v, keys);
    if (found) return found;
  }
  return null;
}

app.post("/api/auth/register-complete", asyncHandler(async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const code = String(req.body?.code ?? "").trim();
  const displayName = String(req.body?.display_name ?? req.body?.displayName ?? email.split("@")[0] ?? "user").trim();
  if (!email.includes("@") || password.length < 6 || !code) { badRequest(res, "Email, password (min 6 karakter), dan kode verifikasi wajib diisi"); return; }
  const ticket = getRegistrationTicket(email);
  if (!ticket) { badRequest(res, "Tiket pendaftaran tidak ditemukan. Verifikasi kode email dulu."); return; }
  const client = new HubitosClient(email);
  const { accessToken, refreshToken } = await client.registerWithEmail(email, password, ticket, displayName);
  deleteRegistrationTicket(email);
  const isFirst = listAccountRows().length === 0;
  upsertAccount({
    email,
    passwordEnc: encryptSecret(password),
    accessTokenEnc: accessToken ? encryptSecret(accessToken) : undefined,
    refreshTokenEnc: refreshToken ? encryptSecret(refreshToken) : undefined,
    displayName,
    isOwner: isFirst ? 1 : 0,
    lastLoginAt: nowIso(),
  });
  const session = createWebSession(email);
  res.cookie(SESSION_COOKIE, session.id, cookieOpts(7 * 24 * 3600_000));
  res.json({ ok: true, account: publicAccount(email) });
}));

app.post("/api/auth/login", asyncHandler(async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  if (!email.includes("@") || !password) { badRequest(res, "Email dan password wajib diisi"); return; }
  const client = new HubitosClient(email);
  const { accessToken, refreshToken } = await client.loginWithEmail(email, password);
  const isFirst = listAccountRows().length === 0;
  upsertAccount({
    email,
    passwordEnc: encryptSecret(password),
    accessTokenEnc: accessToken ? encryptSecret(accessToken) : undefined,
    refreshTokenEnc: refreshToken ? encryptSecret(refreshToken) : undefined,
    isOwner: isFirst ? 1 : 0,
    lastLoginAt: nowIso(),
  });
  // Best-effort balance refresh after login.
  try {
    const billing = await client.getBillingSummary();
    const balance = typeof billing.balance === "number" ? billing.balance : typeof billing.credits === "number" ? billing.credits : null;
    setAccountBalance(email, balance);
    insertBillingSnapshot(email, balance, typeof billing.creditsUsed === "number" ? billing.creditsUsed : null, billing);
  } catch { /* balance is non-fatal */ }
  const session = createWebSession(email);
  res.cookie(SESSION_COOKIE, session.id, cookieOpts(7 * 24 * 3600_000));
  res.json({ ok: true, account: publicAccount(email) });
}));

app.post("/api/auth/logout", (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (sid) deleteWebSession(sid);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});

app.get("/api/auth/me", requireUser, asyncHandler(async (req: AuthedRequest, res) => {
  const email = req.accountEmail as string;
  const client = new HubitosClient(email);
  let me: Record<string, unknown> = {};
  try { me = await client.me(); } catch { me = {}; }
  const account = publicAccount(email);
  res.json({ account, me });
}));

app.get("/api/auth/accounts", requireUser, (_req, res) => {
  res.json({ accounts: listAccountRows().map(toPublicAccount) });
});

app.post("/api/auth/switch-account", requireUser, (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const row = getAccountRow(email);
  if (!row) { notFound(res, "Akun tidak ditemukan"); return; }
  if (row.isActive !== 1) { res.status(403).json({ error: "Akun nonaktif" }); return; }
  const session = createWebSession(email);
  res.cookie(SESSION_COOKIE, session.id, cookieOpts(7 * 24 * 3600_000));
  res.json({ ok: true, account: toPublicAccount(row) });
});

app.delete("/api/auth/accounts/:email", requireUser, (req: AuthedRequest, res) => {
  const email = param(req, "email").toLowerCase();
  if (isOwnerAccount(email)) { res.status(403).json({ error: "Akun owner tidak dapat dihapus" }); return; }
  if (!getAccountRow(email)) { notFound(res, "Akun tidak ditemukan"); return; }
  dbDeleteAccount(email);
  if (req.accountEmail === email) {
    const sid = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (sid) deleteWebSession(sid);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------
app.get("/api/billing", requireUser, asyncHandler(async (req: AuthedRequest, res) => {
  const email = req.accountEmail as string;
  const client = new HubitosClient(email);
  const summary = await client.getBillingSummary();
  const balance = typeof summary.balance === "number" ? summary.balance : typeof summary.credits === "number" ? summary.credits : null;
  const creditsUsed = typeof summary.creditsUsed === "number" ? summary.creditsUsed : typeof summary.totalUsed === "number" ? summary.totalUsed : null;
  setAccountBalance(email, balance);
  insertBillingSnapshot(email, balance, creditsUsed, summary);
  res.json({ account: publicAccount(email), balance, creditsUsed, summary, snapshot: latestBillingSnapshot(email) ?? null });
}));

// ---------------------------------------------------------------------------
// Uploads & media
// ---------------------------------------------------------------------------
function handleUpload(kind: "video" | "image") {
  return [
    requireUser,
    upload.single("file"),
    asyncHandler(async (req: AuthedRequest, res) => {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) { badRequest(res, "File tidak ditemukan (field: file)"); return; }
      const email = req.accountEmail as string;
      const record = {
        id: newId("up_"), accountEmail: email, kind,
        filename: file.filename, originalName: file.originalname,
        path: file.path, size: file.size, mime: file.mimetype, createdAt: nowIso(),
      };
      insertUpload(record);
      res.json({ ok: true, upload: record });
    }),
  ];
}
app.post("/api/upload/video", ...handleUpload("video"));
app.post("/api/upload/image", ...handleUpload("image"));

app.get("/api/media", requireUser, (req: AuthedRequest, res) => {
  res.json({ uploads: listUploads(req.accountEmail as string) });
});

app.post("/api/media/reset", requireUser, (req: AuthedRequest, res) => {
  const email = req.accountEmail as string;
  const rows = deleteUploadsForAccount(email);
  for (const row of rows) {
    try { if (existsSync(row.path)) rmSync(row.path, { force: true }); } catch { /* ignore */ }
  }
  res.json({ ok: true, deleted: rows.length });
});

// ---------------------------------------------------------------------------
// Jobs — swap person (VIDEO_TOOL_KIND_SWAP_PERSON)
// ---------------------------------------------------------------------------
async function runJobInBackground(jobId: string, email: string, videoUploadId: string, imageUploadId: string | null, characterId: string | null): Promise<void> {
  try {
    updateJob(jobId, { status: "running", progress: 5 });
    const client = new HubitosClient(email);
    const video = getUpload(videoUploadId);
    if (!video) throw new Error("Video upload tidak ditemukan");
    const videoStat = statSync(video.path);
    const videoDrive = await client.uploadFileToDrive(video.path, video.originalName, video.mime || "video/mp4", videoStat.size);
    const videoFileId = extractFileId(videoDrive);
    if (!videoFileId) throw new Error("Upload video ke Hubitos Drive gagal: tidak ada file id");
    updateJob(jobId, { progress: 20 });

    let imageFileId: string | null = null;
    let presenterProfileId: string | null = null;
    let imagePath: string | null = null;
    let imageName = "presenter";
    if (characterId) {
      const character = getCharacter(characterId);
      if (!character) throw new Error("Karakter tidak ditemukan");
      imagePath = character.photoPath;
      imageName = character.name;
    } else if (imageUploadId) {
      const image = getUpload(imageUploadId);
      if (!image) throw new Error("Foto upload tidak ditemukan");
      imagePath = image.path;
      imageName = image.originalName;
    }
    if (imagePath) {
      const imageStat = statSync(imagePath);
      const imageDrive = await client.uploadFileToDrive(imagePath, basename(imagePath), "image/jpeg", imageStat.size);
      imageFileId = extractFileId(imageDrive);
      if (imageFileId) {
        const profile = await client.savePresenterProfile({ name: imageName, imageFileId, photoFileId: imageFileId });
        presenterProfileId = (profile.presenterProfileId ?? profile.id ?? profile.profileId) as string | undefined ?? null;
      }
      updateJob(jobId, { progress: 35 });
    }

    const { runId, resultPath, costCredits } = await client.runSwapPerson(
      { videoFileId, imageFileId, presenterProfileId, kind: VIDEO_TOOL_KIND_SWAP_PERSON },
      (p, _status) => updateJob(jobId, { progress: Math.min(95, 35 + Math.round(p * 0.6)) }),
    );
    updateJob(jobId, { status: "success", progress: 100, runId, resultPath, costCredits, finishedAt: nowIso() });
  } catch (e) {
    updateJob(jobId, { status: "failed", progress: 0, error: hubitosErrorMessage(e), finishedAt: nowIso() });
  }
}

app.post("/api/jobs/run", requireUser, asyncHandler(async (req: AuthedRequest, res) => {
  const email = req.accountEmail as string;
  // Frontend mengunggah video/foto dulu lewat /api/upload/* lalu memanggil
  // /api/jobs/run tanpa body. Kalau tidak ada ID upload di body, pakai upload
  // terbaru akun ini (video terbaru, foto terbaru) supaya alurnya tetap jalan.
  const uploads = listUploads(email);
  const latestVideo = uploads.find((u) => u.kind === "video");
  const latestImage = uploads.find((u) => u.kind === "image");
  const videoUploadId = String(req.body?.videoUploadId ?? req.body?.videoId ?? latestVideo?.id ?? "");
  const imageUploadId = req.body?.imageUploadId ? String(req.body.imageUploadId) : (latestImage?.id ?? null);
  const characterId = req.body?.characterId ? String(req.body.characterId) : null;
  if (!videoUploadId) { badRequest(res, "Unggah video referensi dulu sebelum menjalankan job"); return; }
  const video = getUpload(videoUploadId);
  if (!video || video.accountEmail !== email) { notFound(res, "Video upload tidak ditemukan"); return; }
  const jobId = newId("job_");
  insertJob({
    id: jobId, accountEmail: email, filename: video.originalName, kind: "swap-person",
    status: "queued", progress: 0, quoteCredits: null, costCredits: null, runId: null,
    resultPath: null, error: null, createdAt: nowIso(), updatedAt: nowIso(), finishedAt: null,
  });
  // Background: quote + balance check + start + poll (10s, max 20 min) happen
  // inside runSwapPerson; the API returns immediately with status queued/running.
  void runJobInBackground(jobId, email, videoUploadId, imageUploadId, characterId);
  const row = getJobRow(jobId);
  res.status(202).json({ ok: true, job: row ? toPublicJob(row) : null });
}));

app.get("/api/jobs", requireUser, (req: AuthedRequest, res) => {
  const jobs: Job[] = listJobRows(req.accountEmail as string).map(toPublicJob);
  res.json({ jobs });
});

app.get("/api/jobs/:id", requireUser, (req: AuthedRequest, res) => {
  const row = getJobRow(param(req, "id"));
  if (!row || row.accountEmail !== (req.accountEmail as string)) { notFound(res, "Job tidak ditemukan"); return; }
  res.json({ job: toPublicJob(row) });
});

app.get("/api/jobs/:id/download", requireUser, (req: AuthedRequest, res) => {
  const row = getJobRow(param(req, "id"));
  if (!row || row.accountEmail !== (req.accountEmail as string)) { notFound(res, "Job tidak ditemukan"); return; }
  if (!row.resultPath || !existsSync(row.resultPath)) { notFound(res, "Hasil video belum tersedia"); return; }
  res.download(row.resultPath, "hasil_" + (row.runId ?? row.id) + ".mp4");
});

function deleteJobHandler(req: AuthedRequest, res: Response): void {
  const row = getJobRow(param(req, "id"));
  if (!row || row.accountEmail !== (req.accountEmail as string)) { notFound(res, "Job tidak ditemukan"); return; }
  if (row.resultPath && existsSync(row.resultPath)) {
    try { rmSync(row.resultPath, { force: true }); } catch { /* ignore */ }
  }
  dbDeleteJob(param(req, "id"));
  res.json({ ok: true });
}
app.delete("/api/jobs/:id", requireUser, deleteJobHandler);

// ---------------------------------------------------------------------------
// Characters (Karakter)
// ---------------------------------------------------------------------------
app.get("/api/characters", requireUser, (req: AuthedRequest, res) => {
  res.json({ characters: listCharacters(req.accountEmail as string) });
});

app.post("/api/characters", requireUser, upload.single("photo"), asyncHandler(async (req: AuthedRequest, res) => {
  const file = (req as Request & { file?: Express.Multer.File }).file;
  const name = String(req.body?.name ?? "").trim();
  if (!name) { badRequest(res, "Nama karakter wajib diisi"); return; }
  // Photo may come as a file upload, or as an existing image upload id.
  let photoPath: string | null = file ? file.path : null;
  const photoUploadId = req.body?.photoUploadId ? String(req.body.photoUploadId) : null;
  if (!photoPath && photoUploadId) {
    const up = getUpload(photoUploadId);
    if (up) photoPath = up.path;
  }
  if (!photoPath) { badRequest(res, "Foto karakter wajib diunggah (field: photo) atau photoUploadId"); return; }
  const character = { id: newId("char_"), accountEmail: req.accountEmail as string, name, photoPath, createdAt: nowIso() };
  insertCharacter(character);
  res.status(201).json({ ok: true, character });
}));

app.patch("/api/characters/:id", requireUser, (req: AuthedRequest, res) => {
  const character = getCharacter(param(req, "id"));
  if (!character || character.accountEmail !== (req.accountEmail as string)) { notFound(res, "Karakter tidak ditemukan"); return; }
  const name = String(req.body?.name ?? "").trim();
  if (!name) { badRequest(res, "Nama karakter wajib diisi"); return; }
  updateCharacter(character.id, name);
  res.json({ ok: true, character: { ...character, name } });
});

app.delete("/api/characters/:id", requireUser, (req: AuthedRequest, res) => {
  const character = getCharacter(param(req, "id"));
  if (!character || character.accountEmail !== (req.accountEmail as string)) { notFound(res, "Karakter tidak ditemukan"); return; }
  // Confirm deletion on the frontend; here we remove the record and its photo
  // only if no other character references the same file.
  const others = listCharacters().filter((c) => c.id !== character.id && c.photoPath === character.photoPath);
  dbDeleteCharacter(character.id);
  if (others.length === 0 && existsSync(character.photoPath)) {
    try { rmSync(character.photoPath, { force: true }); } catch { /* ignore */ }
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
app.post("/api/admin/setup", asyncHandler(async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const accountPassword = String(req.body?.password ?? "");
  const adminPassword = String(req.body?.adminPassword ?? "");
  if (!email.includes("@") || !accountPassword || !adminPassword) { badRequest(res, "Email, password akun, dan password admin wajib diisi"); return; }
  const result = setupAdmin(email, accountPassword, adminPassword);
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  logAdmin("admin.setup", email, "Admin diatur, owner: " + email, clientIp(req));
  const session = createAdminSession(clientIp(req), ADMIN_SESSION_HOURS);
  res.cookie(ADMIN_COOKIE, session.id, cookieOpts(ADMIN_SESSION_HOURS * 3600_000));
  res.json({ ok: true, setup: true });
}));

app.post("/api/admin/login", asyncHandler(async (req, res) => {
  const password = String(req.body?.password ?? "");
  if (!isAdminSetup()) { res.status(400).json({ error: "Admin belum diatur. Jalankan setup terlebih dahulu." }); return; }
  const locked = getLockUntil();
  if (locked) { res.status(429).json({ error: "Admin terkunci sampai " + locked.toISOString(), lockedUntil: locked.toISOString() }); return; }
  const result = verifyAdminLogin(password, clientIp(req));
  if (!result.ok) {
    await sleep(failedLoginDelayMs());
    res.status(401).json({ error: result.error, lockedUntil: result.lockedUntil ?? null });
    return;
  }
  const session = createAdminSession(clientIp(req), ADMIN_SESSION_HOURS);
  logAdmin("admin.login.success", null, "Login admin berhasil", clientIp(req));
  res.cookie(ADMIN_COOKIE, session.id, cookieOpts(ADMIN_SESSION_HOURS * 3600_000));
  res.json({ ok: true, expiresAt: session.expiresAt });
}));

app.post("/api/admin/logout", requireAdmin, (req: AuthedRequest, res) => {
  if (req.adminSessionId) deleteAdminSession(req.adminSessionId);
  logAdmin("admin.logout", null, null, clientIp(req));
  res.clearCookie(ADMIN_COOKIE, { path: "/" });
  res.json({ ok: true });
});

app.get("/api/admin/status", (req, res) => {
  const sid = req.cookies?.[ADMIN_COOKIE] as string | undefined;
  const session = sid ? getAdminSession(sid) : undefined;
  res.json({ setup: isAdminSetup(), authenticated: Boolean(session), ownerEmail: getAdminOwnerEmail(), failedAttempts: getFailedAttempts(), lockedUntil: getLockUntil()?.toISOString() ?? null });
});

app.get("/api/admin/overview", requireAdmin, (_req, res) => {
  const jobs = listJobRows(undefined, 10000);
  const total = jobs.length;
  const successful = jobs.filter((j) => j.status === "success").length;
  const failed = jobs.filter((j) => j.status === "failed").length;
  const running = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const creditsUsed = jobs.reduce((s, j) => s + (j.costCredits ?? 0), 0);
  const accounts = listAccountRows();
  const balance = accounts.reduce((s, a) => s + (a.balance ?? 0), 0);
  const successRate = total > 0 ? successful / total : 0;
  const byDay: Record<string, number> = {};
  const now = Date.now();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now - i * 86400_000).toISOString().slice(0, 10);
    byDay[d] = 0;
  }
  for (const j of jobs) {
    const d = j.createdAt.slice(0, 10);
    if (d in byDay) byDay[d] += 1;
  }
  res.json({
    total, successful, failed, running, creditsUsed, balance,
    accountCount: accounts.length, successRate,
    activity7d: Object.entries(byDay).map(([date, count]) => ({ date, count })),
  });
});

app.get("/api/admin/accounts", requireAdmin, (_req, res) => {
  res.json({ accounts: listAccountRows().map(toPublicAccount) });
});

app.get("/api/admin/jobs", requireAdmin, (req, res) => {
  const q = String(req.query.q ?? "").toLowerCase();
  const status = String(req.query.status ?? "");
  let jobs = listJobRows(undefined, 500);
  if (q) jobs = jobs.filter((j) => j.accountEmail.toLowerCase().includes(q) || j.filename.toLowerCase().includes(q) || j.id.toLowerCase().includes(q));
  if (status) jobs = jobs.filter((j) => j.status === status);
  res.json({ jobs: jobs.map(toPublicJob) });
});

// Referral — display only. Live per-account via GetReferralSummary. No bonus,
// no withdrawal, no top-up feature.
app.get("/api/admin/referrals", requireAdmin, asyncHandler(async (_req, res) => {
  const accounts = listAccountRows().filter((a) => a.isActive === 1);
  const items: unknown[] = [];
  let totalEarned = 0;
  let totalPromoBalance = 0;
  let totalActiveInvitations = 0;
  for (const account of accounts) {
    try {
      const summary = await new HubitosClient(account.email).getReferralSummary();
      totalEarned += summary.totalEarned ?? 0;
      totalPromoBalance += summary.promoBalance ?? 0;
      totalActiveInvitations += summary.activeInvitations ?? 0;
      items.push(summary);
    } catch (e) {
      items.push({ accountEmail: account.email, referralCode: null, inviteLink: null, promoBalance: null, totalEarned: null, activeInvitations: null, error: hubitosErrorMessage(e) });
    }
  }
  res.json({ referrals: items, totals: { totalEarned, totalPromoBalance, totalActiveInvitations } });
}));

app.get("/api/admin/logs", requireAdmin, (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200) || 200));
  res.json({ logs: listAdminLogs(limit) });
});

app.get("/api/admin/security", requireAdmin, (_req, res) => {
  const logs = listAdminLogs(500);
  const lastLogin = logs.find((l) => l.action === "admin.login.success");
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  res.json({
    failedLoginAttempts24h: countFailedAdminLogins(since),
    failedAttempts: getFailedAttempts(),
    lockedUntil: getLockUntil()?.toISOString() ?? null,
    activeSessions: listAdminSessions().filter((s) => new Date(s.expiresAt).getTime() > Date.now()).length,
    lastLoginAt: lastLogin?.createdAt ?? null,
    ownerEmail: getAdminOwnerEmail(),
  });
});

app.post("/api/admin/change-password", requireAdmin, (req: AuthedRequest, res) => {
  const currentPassword = String(req.body?.currentPassword ?? "");
  const newPassword = String(req.body?.newPassword ?? "");
  const result = changeAdminPassword(currentPassword, newPassword);
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  logAdmin("admin.change-password", null, "Password admin diubah", clientIp(req));
  res.json({ ok: true });
});

app.post("/api/admin/revoke-other-sessions", requireAdmin, (req: AuthedRequest, res) => {
  const revoked = deleteOtherAdminSessions(req.adminSessionId as string);
  logAdmin("admin.revoke-other-sessions", null, "Mencabut " + revoked + " sesi admin lain", clientIp(req));
  res.json({ ok: true, revoked });
});

app.post("/api/admin/accounts/:email/disable", requireAdmin, (req, res) => {
  const email = param(req, "email").toLowerCase();
  if (isOwnerAccount(email)) { res.status(403).json({ error: "Akun owner tidak dapat dinonaktifkan" }); return; }
  const row = getAccountRow(email);
  if (!row) { notFound(res, "Akun tidak ditemukan"); return; }
  const disabled = req.body?.disabled !== undefined ? Boolean(req.body.disabled) : true;
  setAccountActive(email, !disabled);
  logAdmin(disabled ? "admin.account.disable" : "admin.account.reactivate", email, null, clientIp(req));
  res.json({ ok: true, account: publicAccount(email) });
});

app.post("/api/admin/accounts/:email/refresh-balance", requireAdmin, asyncHandler(async (req, res) => {
  const email = param(req, "email").toLowerCase();
  const row = getAccountRow(email);
  if (!row) { notFound(res, "Akun tidak ditemukan"); return; }
  const client = new HubitosClient(email);
  const summary = await client.getBillingSummary();
  const balance = typeof summary.balance === "number" ? summary.balance : typeof summary.credits === "number" ? summary.credits : null;
  setAccountBalance(email, balance);
  insertBillingSnapshot(email, balance, typeof summary.creditsUsed === "number" ? summary.creditsUsed : null, summary);
  logAdmin("admin.account.refresh-balance", email, "Saldo: " + String(balance), clientIp(req));
  res.json({ ok: true, account: publicAccount(email), balance, summary });
}));

function adminDeleteJob(req: AuthedRequest, res: Response): void {
  const row = getJobRow(param(req, "id"));
  if (!row) { notFound(res, "Job tidak ditemukan"); return; }
  if (row.resultPath && existsSync(row.resultPath)) {
    try { rmSync(row.resultPath, { force: true }); } catch { /* ignore */ }
  }
  dbDeleteJob(param(req, "id"));
  logAdmin("admin.job.delete", row.id, row.accountEmail + " / " + row.filename, clientIp(req));
  res.json({ ok: true });
}
app.delete("/api/admin/jobs/:id", requireAdmin, adminDeleteJob);
app.post("/api/admin/jobs/:id", requireAdmin, adminDeleteJob);

// Unknown /api route -> JSON 404 (not the SPA fallback / Express HTML page).
app.use("/api", (_req, res) => { res.status(404).json({ error: "Endpoint tidak ditemukan" }); });

// ---------------------------------------------------------------------------
// Frontend (production): serve ../frontend/dist if it exists
// ---------------------------------------------------------------------------
const FRONTEND_DIST = join(BACKEND_DIR, "..", "frontend", "dist");
if (existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get(/^(?!\/api).*/, (_req, res) => { res.sendFile(join(FRONTEND_DIST, "index.html")); });
} else {
  app.get("/", (_req, res) => { res.json({ ok: true, service: "motion-control-backend", api: "/api/health" }); });
}

// Error handler — never leak tokens / stack details to the client.
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  const status = err instanceof HubitosError && err.status ? err.status : 500;
  res.status(status).json({ error: hubitosErrorMessage(err) || "Terjadi kesalahan server" });
});

app.listen(PORT, () => {
  console.log("Motion Control backend listening on http://localhost:" + PORT);
});
