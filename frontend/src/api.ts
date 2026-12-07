/**
 * Motion Control — lapisan API frontend.
 *
 * Semua panggilan HANYA ke jalur relatif `/api` pada server yang sama
 * (di mode dev, Vite mem-proxy `/api` ke http://localhost:8000).
 * Frontend tidak pernah memanggil layanan eksternal secara langsung
 * dan tidak pernah menyimpan token atau kata sandi layanan eksternal.
 * Sesi web memakai cookie HttpOnly yang dikelola backend.
 */

export type JobStatus = 'berjalan' | 'selesai' | 'gagal' | 'menunggu' | 'running' | 'completed' | 'failed' | 'pending';

export interface Job {
  id: string;
  run_id: string;
  filename?: string;
  video_filename?: string;
  status: JobStatus;
  status_text?: string;
  progress?: number;
  credits_used?: number;
  kredit?: number;
  created_at?: string;
  updated_at?: string;
  finished_at?: string;
  error?: string;
  log?: string[];
  result_url?: string;
  download_url?: string;
}

export interface Account {
  id?: string;
  email: string;
  display_name?: string;
  displayName?: string;
  balance?: number;
  saldo?: number;
  credits?: number;
  is_active?: boolean;
  active?: boolean;
  created_at?: string;
  last_login?: string;
}

export interface MeResponse {
  email: string;
  display_name?: string;
  displayName?: string;
  balance?: number;
  saldo?: number;
  credits?: number;
  referral?: ReferralInfo | null;
}

export interface ReferralInfo {
  kode_referral?: string;
  referral_code?: string;
  link_referral?: string;
  invite_link?: string;
}

export interface BillingSummary {
  balance?: number;
  saldo?: number;
  credits?: number;
  total_spent?: number;
  total_digunakan?: number;
  currency?: string;
}

export interface MediaStatus {
  video?: { filename: string; size: number; duration?: number; width?: number; height?: number } | null;
  image?: { filename: string; size: number; width?: number; height?: number } | null;
}

export interface Character {
  id: string;
  name: string;
  photoDataUrl: string;
  createdAt: string;
}

/** Baris referral per akun — hanya untuk ditampilkan di admin. */
export interface AdminReferralRow {
  email: string;
  display_name?: string;
  referral_code: string;
  invite_link: string;
  promo_balance: number;
  total_earned: number;
  active_invitations: number;
}

export interface AdminStats {
  total_jobs: number;
  successful_jobs: number;
  failed_jobs: number;
  running_jobs: number;
  credits_used: number;
  balance: number;
  account_count: number;
  success_rate: number;
  activity_7d: { date: string; count: number }[];
}

export interface AdminAccountRow extends Account {
  referral_code?: string;
  promo_balance?: number;
  total_earned?: number;
  active_invitations?: number;
}

export interface AdminLogEntry {
  id?: string;
  time?: string;
  created_at?: string;
  type: string;
  message: string;
  email?: string;
}

export interface AdminSecurityInfo {
  failed_logins: number;
  active_sessions: number;
  last_login?: string;
  owner_email?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b.detail === 'string') return b.detail;
    if (typeof b.message === 'string') return b.message;
    if (typeof b.error === 'string') return b.error;
  }
  if (typeof body === 'string' && body) return body;
  return fallback;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    ...init,
  });
  const body = await parseBody(res);
  if (!res.ok) throw new ApiError(res.status, errorMessage(body, `Permintaan gagal (${res.status})`));
  return body as T;
}

async function upload<T>(path: string, file: File, field: string): Promise<T> {
  const form = new FormData();
  form.append(field, file);
  const res = await fetch(`/api${path}`, { method: 'POST', credentials: 'include', body: form });
  const body = await parseBody(res);
  if (!res.ok) throw new ApiError(res.status, errorMessage(body, `Unggah gagal (${res.status})`));
  return body as T;
}

/** Normalisasi status job dari backend ke label Indonesia. */
export function normaliseStatus(s: JobStatus | string): 'Berjalan' | 'Selesai' | 'Gagal' | 'Menunggu' {
  const v = String(s).toLowerCase();
  if (v === 'selesai' || v === 'completed' || v === 'success') return 'Selesai';
  if (v === 'gagal' || v === 'failed' || v === 'error') return 'Gagal';
  if (v === 'menunggu' || v === 'pending' || v === 'queued') return 'Menunggu';
  return 'Berjalan';
}

/** Normalisasi bentuk balasan backend (camelCase + dibungkus objek) ke bentuk
 *  yang dipakai App.tsx. Backend mengembalikan { accounts: [...] },
 *  { jobs: [...] }, { account, me }, dsb. — adapter di sini yang menerjemahkannya,
 *  supaya App tidak perlu tahu bentuk mentah backend. */
function toAccount(row: Record<string, unknown>): Account {
  return {
    email: String(row.email ?? ''),
    display_name: (row.displayName as string | undefined) ?? (row.display_name as string | undefined),
    displayName: (row.displayName as string | undefined) ?? (row.display_name as string | undefined),
    balance: (row.balance as number | undefined) ?? undefined,
    saldo: (row.balance as number | undefined) ?? undefined,
    credits: (row.balance as number | undefined) ?? undefined,
    is_active: Boolean(row.isActive ?? row.is_active ?? true),
    active: Boolean(row.isActive ?? row.is_active ?? true),
    created_at: row.createdAt as string | undefined,
    last_login: row.lastLoginAt as string | undefined,
  };
}

function toJob(row: Record<string, unknown>): Job {
  const id = String(row.id ?? row.runId ?? row.run_id ?? '');
  return {
    id,
    run_id: String(row.runId ?? row.run_id ?? id),
    filename: (row.filename as string | undefined) ?? (row.video_filename as string | undefined),
    video_filename: (row.filename as string | undefined) ?? (row.video_filename as string | undefined),
    status: String(row.status ?? 'queued') as JobStatus,
    progress: (row.progress as number | undefined) ?? 0,
    credits_used: (row.costCredits as number | undefined) ?? (row.quoteCredits as number | undefined) ?? (row.credits_used as number | undefined),
    kredit: (row.costCredits as number | undefined) ?? (row.quoteCredits as number | undefined),
    created_at: row.createdAt as string | undefined,
    updated_at: row.updatedAt as string | undefined,
    finished_at: (row.finishedAt as string | undefined) ?? (row.finished_at as string | undefined),
    error: (row.error as string | undefined) ?? undefined,
    download_url: `/api/jobs/${encodeURIComponent(id)}/download`,
  };
}

function toMe(body: Record<string, unknown>): MeResponse {
  const account = (body.account as Record<string, unknown> | undefined) ?? body;
  return {
    email: String(account.email ?? body.email ?? ''),
    display_name: (account.displayName as string | undefined) ?? (account.display_name as string | undefined),
    displayName: (account.displayName as string | undefined) ?? (account.display_name as string | undefined),
    balance: (account.balance as number | undefined) ?? (body.balance as number | undefined) ?? undefined,
    saldo: (account.balance as number | undefined) ?? (body.balance as number | undefined) ?? undefined,
    credits: (account.balance as number | undefined) ?? (body.balance as number | undefined) ?? undefined,
  };
}

export const api = {
  // --- Auth: email -> kode -> kata sandi / nama tampilan ---
  registerStart: (email: string) =>
    request<{ ok: boolean; message?: string }>('/auth/register-start', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  registerVerify: (email: string, code: string) =>
    request<{ ok: boolean; ticket?: string; message?: string }>('/auth/register-verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  registerComplete: async (email: string, code: string, password: string, displayName: string) => {
    const body = await request<Record<string, unknown>>('/auth/register-complete', {
      method: 'POST',
      body: JSON.stringify({ email, code, password, display_name: displayName }),
    });
    return toMe(body);
  },
  login: async (email: string, password: string) => {
    const body = await request<Record<string, unknown>>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    return toMe(body);
  },
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: async () => {
    const body = await request<Record<string, unknown>>('/auth/me');
    return toMe(body);
  },
  listAccounts: async () => {
    const body = await request<{ accounts?: Record<string, unknown>[] }>('/auth/accounts');
    return (body.accounts ?? []).map(toAccount);
  },
  switchAccount: async (email: string) => {
    const body = await request<Record<string, unknown>>('/auth/switch-account', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return toMe(body);
  },
  deleteAccount: (email: string) =>
    request<{ ok: boolean }>(`/auth/accounts/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    }),

  // --- Saldo ---
  billing: async () => {
    const body = await request<Record<string, unknown>>('/billing');
    const balance = (body.balance as number | undefined) ?? null;
    return {
      balance: balance ?? undefined,
      saldo: balance ?? undefined,
      credits: balance ?? undefined,
      total_spent: (body.creditsUsed as number | undefined) ?? undefined,
      total_digunakan: (body.creditsUsed as number | undefined) ?? undefined,
    } as BillingSummary;
  },

  // --- Media ---
  uploadVideo: (file: File) => upload<MediaStatus>('/upload/video', file, 'file'),
  uploadImage: (file: File) => upload<MediaStatus>('/upload/image', file, 'file'),
  mediaStatus: () => request<MediaStatus>('/media'),
  resetMedia: () => request<{ ok: boolean }>('/media/reset', { method: 'POST' }),

  // --- Job ---
  runJob: async () => {
    const body = await request<Record<string, unknown>>('/jobs/run', { method: 'POST', body: JSON.stringify({}) });
    return toJob((body.job as Record<string, unknown> | undefined) ?? body);
  },
  listJobs: async () => {
    const body = await request<{ jobs?: Record<string, unknown>[] }>('/jobs');
    return (body.jobs ?? []).map(toJob);
  },
  getJob: async (runId: string) => {
    const body = await request<Record<string, unknown>>(`/jobs/${encodeURIComponent(runId)}`);
    return toJob((body.job as Record<string, unknown> | undefined) ?? body);
  },
  deleteJob: (runId: string) =>
    request<{ ok: boolean }>(`/jobs/${encodeURIComponent(runId)}`, { method: 'DELETE' }),
  jobDownloadUrl: (runId: string) => `/api/jobs/${encodeURIComponent(runId)}/download`,
  health: () => request<{ ok: boolean; status?: string }>('/health'),

  // --- Admin (hanya setelah login admin; tidak ada menu admin untuk pengguna biasa) ---
  adminStatus: () => request<{ setup: boolean; authenticated: boolean; ownerEmail?: string | null }>('/admin/status'),
  adminSetup: (email: string, password: string, adminPassword: string) =>
    request<{ ok: boolean }>('/admin/setup', {
      method: 'POST',
      body: JSON.stringify({ email, password, adminPassword }),
    }),
  adminLogin: (password: string) =>
    request<{ ok: boolean }>('/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  adminLogout: () => request<{ ok: boolean }>('/admin/logout', { method: 'POST' }),
  adminStats: async () => {
    const b = await request<Record<string, unknown>>('/admin/overview');
    return {
      total_jobs: (b.total as number | undefined) ?? 0,
      successful_jobs: (b.successful as number | undefined) ?? 0,
      failed_jobs: (b.failed as number | undefined) ?? 0,
      running_jobs: (b.running as number | undefined) ?? 0,
      credits_used: (b.creditsUsed as number | undefined) ?? 0,
      balance: (b.balance as number | undefined) ?? 0,
      account_count: (b.accountCount as number | undefined) ?? 0,
      success_rate: (b.successRate as number | undefined) ?? 0,
      activity_7d: (b.activity7d as { date: string; count: number }[] | undefined) ?? [],
    } as AdminStats;
  },
  adminAccounts: async () => {
    const body = await request<{ accounts?: Record<string, unknown>[] }>('/admin/accounts');
    return (body.accounts ?? []).map(toAccount);
  },
  adminRefreshBalance: (email: string) =>
    request<{ ok: boolean; balance?: number }>(`/admin/accounts/${encodeURIComponent(email)}/refresh-balance`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  adminToggleAccount: (email: string, active: boolean) =>
    request<{ ok: boolean }>(`/admin/accounts/${encodeURIComponent(email)}/disable`, {
      method: 'POST',
      body: JSON.stringify({ disabled: !active }),
    }),
  adminJobs: async () => {
    const body = await request<{ jobs?: Record<string, unknown>[] }>('/admin/jobs');
    return (body.jobs ?? []).map(toJob);
  },
  adminDeleteJob: (runId: string) =>
    request<{ ok: boolean }>(`/admin/jobs/${encodeURIComponent(runId)}`, { method: 'DELETE' }),
  adminReferral: async () => {
    const body = await request<{ referrals?: Record<string, unknown>[] }>('/admin/referrals');
    return (body.referrals ?? []).map((r) => ({
      email: String(r.accountEmail ?? r.email ?? ''),
      display_name: (r.displayName as string | undefined) ?? undefined,
      referral_code: String(r.referralCode ?? r.referral_code ?? ''),
      invite_link: String(r.inviteLink ?? r.invite_link ?? ''),
      promo_balance: Number(r.promoBalance ?? r.promo_balance ?? 0) || 0,
      total_earned: Number(r.totalEarned ?? r.total_earned ?? 0) || 0,
      active_invitations: Number(r.activeInvitations ?? r.active_invitations ?? 0) || 0,
    }) as AdminReferralRow);
  },
  adminLog: async () => {
    const body = await request<{ logs?: Record<string, unknown>[] }>('/admin/logs');
    return (body.logs ?? []).map((l) => ({
      id: String(l.id ?? ''),
      time: (l.createdAt as string | undefined) ?? (l.created_at as string | undefined),
      created_at: (l.createdAt as string | undefined) ?? (l.created_at as string | undefined),
      type: String(l.action ?? l.type ?? ''),
      message: String(l.detail ?? l.message ?? l.action ?? ''),
      email: (l.target as string | undefined) ?? (l.email as string | undefined),
    }) as AdminLogEntry);
  },
  adminSecurity: async () => {
    const b = await request<Record<string, unknown>>('/admin/security');
    return {
      failed_logins: (b.failedLoginAttempts24h as number | undefined) ?? (b.failedAttempts as number | undefined) ?? 0,
      active_sessions: (b.activeSessions as number | undefined) ?? 0,
      last_login: (b.lastLoginAt as string | undefined) ?? undefined,
      owner_email: (b.ownerEmail as string | undefined) ?? undefined,
    } as AdminSecurityInfo;
  },
  adminChangePassword: (oldPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/admin/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: oldPassword, newPassword }),
    }),
  adminRevokeSessions: () =>
    request<{ ok: boolean }>('/admin/revoke-other-sessions', { method: 'POST' }),
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m} mnt ${s} dtk` : `${s} dtk`;
}

export function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}
