// Hubitos API client (Connect protocol over HTTPS).
// Base: https://api.hubitos.ai
// Every endpoint URL below is written out in full, never truncated.
// No token is ever sent to the browser: tokens live only in the server-side
// SQLite database (encrypted) and in Authorization headers to Hubitos.
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { RESULT_DIR, decryptSecret, encryptSecret, getAccountRow, upsertAccount } from "./db.js";
import type { BillingSummary, ReferralSummary, VideoToolQuote, VideoToolResult } from "./types.js";

export const HUBITOS_BASE = "https://api.hubitos.ai";

// AuthService — full endpoint URLs
export const AUTH_START_EMAIL_REGISTRATION_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/StartEmailRegistration";
export const AUTH_VERIFY_EMAIL_REGISTRATION_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/VerifyEmailRegistration";
export const AUTH_REGISTER_WITH_EMAIL_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/RegisterWithEmail";
export const AUTH_LOGIN_WITH_EMAIL_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/LoginWithEmail";
export const AUTH_REFRESH_TOKEN_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/RefreshToken";
export const AUTH_ME_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/Me";
// BillingService — full endpoint URL
export const BILLING_GET_BILLING_SUMMARY_URL = "https://api.hubitos.ai/hubitos.api.v1.BillingService/GetBillingSummary";
// DriveService — full endpoint URLs
export const DRIVE_PRESIGN_UPLOAD_URL = "https://api.hubitos.ai/hubitos.api.v1.DriveService/PresignUpload";
export const DRIVE_COMMIT_UPLOAD_URL = "https://api.hubitos.ai/hubitos.api.v1.DriveService/CommitUpload";
// VideoStudioService — full endpoint URL
export const VIDEO_STUDIO_SAVE_PRESENTER_PROFILE_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoStudioService/SavePresenterProfile";
// VideoToolService — full endpoint URLs
export const VIDEO_TOOL_QUOTE_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/QuoteVideoTool";
export const VIDEO_TOOL_START_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/StartVideoTool";
export const VIDEO_TOOL_GET_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/GetVideoTool";
// ReferralService — full endpoint URL
export const REFERRAL_GET_REFERRAL_SUMMARY_URL = "https://api.hubitos.ai/hubitos.api.v1.ReferralService/GetReferralSummary";

export const VIDEO_TOOL_KIND_SWAP_PERSON = "VIDEO_TOOL_KIND_SWAP_PERSON";

const HUBITOS_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0",
  "Accept-Language": "id",
  Referer: "https://app.hubitos.ai/",
  Origin: "https://app.hubitos.ai",
  "connect-protocol-version": "1",
};

export class HubitosError extends Error {
  status: number;
  body: string;
  constructor(message: string, status = 0, body = "") {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function pickToken(data: Record<string, unknown>): { accessToken: string | null; refreshToken: string | null } {
  const nested = (data.token ?? data.tokens ?? data.auth ?? {}) as Record<string, unknown>;
  const access =
    (data.accessToken as string | undefined) ??
    (data.access_token as string | undefined) ??
    (nested.accessToken as string | undefined) ??
    (nested.access_token as string | undefined) ??
    null;
  const refresh =
    (data.refreshToken as string | undefined) ??
    (data.refresh_token as string | undefined) ??
    (nested.refreshToken as string | undefined) ??
    (nested.refresh_token as string | undefined) ??
    null;
  return { accessToken: access, refreshToken: refresh };
}

function quoteCredits(q: VideoToolQuote): number {
  const v = q.totalCredits ?? q.credits ?? q.price;
  return typeof v === "number" ? v : 0;
}

/** Per-account client. Tokens are loaded from / saved to the DB, never exposed. */
export class HubitosClient {
  readonly email: string;
  private accessToken: string | null = null;
  private refreshTokenValue: string | null = null;

  constructor(email: string) {
    this.email = email.toLowerCase();
    const row = getAccountRow(this.email);
    if (row?.accessTokenEnc) {
      try { this.accessToken = decryptSecret(row.accessTokenEnc); } catch { this.accessToken = null; }
    }
    if (row?.refreshTokenEnc) {
      try { this.refreshTokenValue = decryptSecret(row.refreshTokenEnc); } catch { this.refreshTokenValue = null; }
    }
  }

  private saveTokens(access: string | null, refresh: string | null): void {
    if (access) this.accessToken = access;
    if (refresh) this.refreshTokenValue = refresh;
    upsertAccount({
      email: this.email,
      accessTokenEnc: access ? encryptSecret(access) : undefined,
      refreshTokenEnc: refresh ? encryptSecret(refresh) : undefined,
    });
  }

  private getStoredPassword(): string | null {
    const row = getAccountRow(this.email);
    if (!row?.passwordEnc) return null;
    try { return decryptSecret(row.passwordEnc); } catch { return null; }
  }

  /** Low-level Connect call. Auto-refreshes on 401/403, falls back to LoginWithEmail. */
  async call(url: string, body: Record<string, unknown>, opts: { auth?: boolean; retry?: boolean } = {}): Promise<Record<string, unknown>> {
    const auth = opts.auth !== false;
    const headers: Record<string, string> = { ...HUBITOS_HEADERS };
    if (auth && this.accessToken) headers.Authorization = "Bearer " + this.accessToken;
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try { data = text ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && auth && opts.retry !== false) {
        // 1) Try RefreshToken, 2) fall back to LoginWithEmail with stored password.
        if (await this.tryRefresh()) return this.call(url, body, { auth, retry: false });
        if (await this.tryRelogin()) return this.call(url, body, { auth, retry: false });
      }
      const msg = (data.message as string) || (data.error as string) || ("Hubitos request failed: " + res.status);
      throw new HubitosError(msg, res.status, text);
    }
    return data;
  }

  async tryRefresh(): Promise<boolean> {
    if (!this.refreshTokenValue) return false;
    try {
      const data = await this.call(AUTH_REFRESH_TOKEN_URL, { refreshToken: this.refreshTokenValue }, { auth: false, retry: false });
      const t = pickToken(data);
      if (!t.accessToken) return false;
      this.saveTokens(t.accessToken, t.refreshToken);
      return true;
    } catch { return false; }
  }

  async tryRelogin(): Promise<boolean> {
    const password = this.getStoredPassword();
    if (!password) return false;
    try {
      const data = await this.call(AUTH_LOGIN_WITH_EMAIL_URL, { email: this.email, password }, { auth: false, retry: false });
      const t = pickToken(data);
      if (!t.accessToken) return false;
      this.saveTokens(t.accessToken, t.refreshToken);
      return true;
    } catch { return false; }
  }

  // -- AuthService -----------------------------------------------------------
  async startEmailRegistration(email: string): Promise<Record<string, unknown>> {
    return this.call(AUTH_START_EMAIL_REGISTRATION_URL, { email }, { auth: false });
  }
  async verifyEmailRegistration(email: string, code: string): Promise<Record<string, unknown>> {
    return this.call(AUTH_VERIFY_EMAIL_REGISTRATION_URL, { email, code }, { auth: false });
  }
  async registerWithEmail(email: string, password: string, ticket: string, displayName: string): Promise<{ accessToken: string | null; refreshToken: string | null; data: Record<string, unknown> }> {
    const data = await this.call(AUTH_REGISTER_WITH_EMAIL_URL, { registrationTicket: ticket, password, displayName }, { auth: false });
    const t = pickToken(data);
    return { ...t, data };
  }
  async loginWithEmail(email: string, password: string): Promise<{ accessToken: string | null; refreshToken: string | null; data: Record<string, unknown> }> {
    const data = await this.call(AUTH_LOGIN_WITH_EMAIL_URL, { email, password }, { auth: false });
    const t = pickToken(data);
    if (t.accessToken) this.saveTokens(t.accessToken, t.refreshToken);
    return { ...t, data };
  }
  async refreshToken(): Promise<boolean> {
    return this.tryRefresh();
  }
  async me(): Promise<Record<string, unknown>> {
    return this.call(AUTH_ME_URL, {});
  }

  // -- BillingService --------------------------------------------------------
  async getBillingSummary(): Promise<BillingSummary> {
    const data = await this.call(BILLING_GET_BILLING_SUMMARY_URL, {});
    return data as BillingSummary;
  }

  // -- DriveService ----------------------------------------------------------
  async presignUpload(filename: string, contentType: string, size: number): Promise<Record<string, unknown>> {
    return this.call(DRIVE_PRESIGN_UPLOAD_URL, { filename, fileName: filename, contentType, size });
  }
  async commitUpload(uploadId: string, key?: string): Promise<Record<string, unknown>> {
    return this.call(DRIVE_COMMIT_UPLOAD_URL, { uploadId, key });
  }

  /** PUT a local file to a presigned R2 URL, then commit it with Hubitos. */
  async uploadFileToDrive(localPath: string, filename: string, contentType: string, size: number): Promise<Record<string, unknown>> {
    const presign = await this.presignUpload(filename, contentType, size);
    const uploadUrl = (presign.uploadUrl ?? presign.presignedUrl ?? presign.url) as string | undefined;
    const uploadId = (presign.uploadId ?? presign.id ?? presign.key) as string | undefined;
    const key = (presign.key as string | undefined) ?? undefined;
    if (!uploadUrl || !uploadId) throw new HubitosError("PresignUpload did not return an upload URL / id");
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(localPath);
    const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: bytes });
    if (!put.ok) throw new HubitosError("PUT to presigned R2 URL failed: " + put.status, put.status);
    return this.commitUpload(uploadId, key);
  }

  // -- VideoStudioService ----------------------------------------------------
  async savePresenterProfile(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(VIDEO_STUDIO_SAVE_PRESENTER_PROFILE_URL, input);
  }

  // -- VideoToolService ------------------------------------------------------
  async quoteVideoTool(input: Record<string, unknown>): Promise<VideoToolQuote> {
    const data = await this.call(VIDEO_TOOL_QUOTE_URL, input);
    return data as VideoToolQuote;
  }
  async startVideoTool(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(VIDEO_TOOL_START_URL, input);
  }
  async getVideoTool(runId: string): Promise<VideoToolResult> {
    const data = await this.call(VIDEO_TOOL_GET_URL, { runId, id: runId });
    return data as VideoToolResult;
  }

  /**
   * Full swap-person run: quote -> balance check -> start -> poll.
   * Balance check rejects before Start when balance < quote.
   * Polls GetVideoTool every 10s, max 20 minutes (120 polls).
   * On success downloads the result to hasil_output/hasil_<run_id>.mp4
   * and returns its absolute path.
   */
  async runSwapPerson(input: {
    videoFileId?: string | null;
    imageFileId?: string | null;
    presenterProfileId?: string | null;
    [key: string]: unknown;
  }, onProgress?: (p: number, status: string) => void): Promise<{ runId: string; resultPath: string; costCredits: number }> {
    const quoteInput: Record<string, unknown> = { kind: VIDEO_TOOL_KIND_SWAP_PERSON };
    for (const [k, v] of Object.entries(input)) if (v !== null && v !== undefined) quoteInput[k] = v;
    const quote = await this.quoteVideoTool(quoteInput);
    const cost = quoteCredits(quote);
    const billing = await this.getBillingSummary();
    const balance = typeof billing.balance === "number" ? billing.balance : typeof billing.credits === "number" ? billing.credits : null;
    if (balance !== null && cost > 0 && balance < cost) {
      throw new HubitosError("Saldo tidak cukup: saldo " + balance + ", dibutuhkan " + cost + " kredit.");
    }
    const started = await this.startVideoTool(quoteInput);
    const runId = (started.runId ?? started.id ?? started.toolRunId) as string | undefined;
    if (!runId) throw new HubitosError("StartVideoTool did not return a run id");
    const resultPath = await this.pollUntilDone(runId, onProgress);
    return { runId, resultPath, costCredits: cost };
  }

  async pollUntilDone(runId: string, onProgress?: (p: number, status: string) => void): Promise<string> {
    const maxPolls = 120; // 120 x 10s = 20 minutes
    for (let i = 0; i < maxPolls; i++) {
      const res = await this.getVideoTool(runId);
      const status = String(res.status ?? res.state ?? "").toLowerCase();
      const progress = typeof res.progress === "number" ? res.progress : 0;
      if (onProgress) onProgress(progress, status);
      if (status.includes("success") || status.includes("complete") || status.includes("done")) {
        const url = (res.resultUrl ?? res.videoUrl ?? res.downloadUrl ?? res.outputUrl) as string | undefined;
        if (!url) throw new HubitosError("Video selesai tetapi Hubitos tidak mengembalikan URL hasil");
        return this.downloadResult(runId, url);
      }
      if (status.includes("fail") || status.includes("error") || status.includes("cancel")) {
        throw new HubitosError((res.error as string) || (res.message as string) || "VideoTool gagal: " + status);
      }
      await new Promise((r) => setTimeout(r, 10_000));
    }
    throw new HubitosError("VideoTool timeout setelah 20 menit polling");
  }

  async downloadResult(runId: string, url: string): Promise<string> {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new HubitosError("Gagal mengunduh hasil video: " + res.status, res.status);
    const outPath = join(RESULT_DIR, "hasil_" + runId + ".mp4");
    const stream = createWriteStream(outPath);
    await pipeline(res.body as unknown as NodeJS.ReadableStream, stream);
    return outPath;
  }

  // -- ReferralService (display only) ---------------------------------------
  async getReferralSummary(): Promise<ReferralSummary> {
    const data = await this.call(REFERRAL_GET_REFERRAL_SUMMARY_URL, {});
    const d = data as Record<string, unknown>;
    const nested = (d.referral ?? d.summary ?? {}) as Record<string, unknown>;
    const pick = (k: string): unknown => d[k] ?? nested[k] ?? null;
    return {
      accountEmail: this.email,
      referralCode: (pick("referralCode") ?? pick("code")) as string | null,
      inviteLink: (pick("inviteLink") ?? pick("inviteUrl")) as string | null,
      promoBalance: (pick("promoBalance") as number | null) ?? null,
      totalEarned: (pick("totalEarned") as number | null) ?? null,
      activeInvitations: (pick("activeInvitations") as number | null) ?? null,
      raw: data,
    };
  }
}
