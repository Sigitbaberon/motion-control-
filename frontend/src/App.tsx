import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  formatBytes,
  formatDate,
  formatDuration,
  normaliseStatus,
} from './api';
import type {
  Account,
  AdminAccountRow,
  AdminLogEntry,
  AdminReferralRow,
  AdminSecurityInfo,
  AdminStats,
  Character,
  Job,
  MeResponse,
} from './api';

type Page = 'buat' | 'riwayat' | 'akun' | 'karakter' | 'panduan' | 'admin';
type Theme = 'system' | 'light' | 'dark';
type AdminTab = 'statistik' | 'akun' | 'job' | 'referral' | 'log' | 'keamanan';
type RegisterStep = 1 | 2 | 3;

const NAV: { id: Page; label: string; icon: string }[] = [
  { id: 'buat', label: 'Buat Video', icon: '🎬' },
  { id: 'riwayat', label: 'Riwayat', icon: '🕘' },
  { id: 'akun', label: 'Akun', icon: '👤' },
  { id: 'karakter', label: 'Karakter', icon: '🧑' },
  { id: 'panduan', label: 'Panduan', icon: '📖' },
];

const PAGE_TITLE: Record<Page, string> = {
  buat: 'Buat Video',
  riwayat: 'Riwayat & Hasil',
  akun: 'Akun & Saldo',
  karakter: 'Karakter',
  panduan: 'Panduan',
  admin: 'Dashboard Admin',
};

const ADMIN_TABS: { id: AdminTab; label: string }[] = [
  { id: 'statistik', label: 'Statistik' },
  { id: 'akun', label: 'Akun' },
  { id: 'job', label: 'Job' },
  { id: 'referral', label: 'Referral' },
  { id: 'log', label: 'Log' },
  { id: 'keamanan', label: 'Keamanan' },
];

function loadCharacters(): Character[] {
  try {
    return JSON.parse(localStorage.getItem('mc_characters') ?? '[]') as Character[];
  } catch {
    return [];
  }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Gagal membaca file'));
    r.readAsDataURL(file);
  });
}

/** Unggah dengan progres nyata (XMLHttpRequest) — tetap hanya ke /api. */
function uploadWithProgress(
  path: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Unggah gagal (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Unggah gagal: tidak dapat terhubung ke server'));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

function downloadCsv(filename: string, rows: string[][]): void {
  const csv = rows
    .map((r) => r.map((c) => `"${String(c).split('"').join('""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [page, setPage] = useState<Page>('buat');
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('mc_theme') as Theme) || 'system',
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [me, setMe] = useState<MeResponse | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [characters, setCharacters] = useState<Character[]>(loadCharacters);
  const [toast, setToast] = useState('');

  // --- Admin tersembunyi: menu admin TIDAK ditampilkan untuk pengguna biasa. ---
  const [isAdmin, setIsAdmin] = useState(
    () => localStorage.getItem('mc_admin') === '1',
  );
  const [adminTab, setAdminTab] = useState<AdminTab>('statistik');
  const [showAdminLogin, setShowAdminLogin] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);
  // Mode setup admin (pertama kali): buktikan kepemilikan akun tersimpan,
  // lalu buat kata sandi admin. Null = belum dicek ke server.
  const [adminNeedsSetup, setAdminNeedsSetup] = useState<boolean | null>(null);
  const [setupEmail, setSetupEmail] = useState('');
  const [setupAccountPassword, setSetupAccountPassword] = useState('');
  const [setupAdminPassword, setSetupAdminPassword] = useState('');
  const [setupAdminPassword2, setSetupAdminPassword2] = useState('');
  const logoTaps = useRef<number[]>([]);

  // --- Buat Video ---
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [videoMeta, setVideoMeta] = useState<{ duration: number; width: number; height: number } | null>(null);
  const [videoUploaded, setVideoUploaded] = useState(false);
  const [photoUploaded, setPhotoUploaded] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [running, setRunning] = useState(false);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [jobLog, setJobLog] = useState<string[]>([]);

  // --- Riwayat ---
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'Semua' | 'Berjalan' | 'Selesai' | 'Gagal'>('Semua');
  const [sort, setSort] = useState<'terbaru' | 'terlama' | 'nama'>('terbaru');

  // --- Akun: daftar & masuk ---
  const [regStep, setRegStep] = useState<RegisterStep>(1);
  const [regEmail, setRegEmail] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regName, setRegName] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);

  // --- Karakter ---
  const [charName, setCharName] = useState('');
  const [charFile, setCharFile] = useState<File | null>(null);
  const [editingCharId, setEditingCharId] = useState('');
  const [editingCharName, setEditingCharName] = useState('');

  // --- Admin data ---
  const [adminStats, setAdminStats] = useState<AdminStats | null>(null);
  const [adminAccounts, setAdminAccounts] = useState<AdminAccountRow[]>([]);
  const [adminJobs, setAdminJobs] = useState<Job[]>([]);
  const [adminReferral, setAdminReferral] = useState<AdminReferralRow[]>([]);
  const [adminLog, setAdminLog] = useState<AdminLogEntry[]>([]);
  const [adminSecurity, setAdminSecurity] = useState<AdminSecurityInfo | null>(null);
  const [refSearch, setRefSearch] = useState('');
  const [refSort, setRefSort] = useState<'email' | 'earned' | 'invites'>('email');
  const [adminAccountFilter, setAdminAccountFilter] = useState<'semua' | 'aktif' | 'nonaktif'>('semua');
  const [adminJobSearch, setAdminJobSearch] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [oldAdminPassword, setOldAdminPassword] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('mc_theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('mc_characters', JSON.stringify(characters));
  }, [characters]);

  const refreshMe = useCallback(async () => {
    try {
      const data = await api.me();
      setMe(data);
      setBalance(data.balance ?? data.saldo ?? data.credits ?? null);
    } catch {
      setMe(null);
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      setJobs(await api.listJobs());
    } catch {
      /* backend belum berjalan — riwayat tetap menampilkan data lokal yang ada */
    }
  }, []);

  const refreshAccounts = useCallback(async () => {
    try {
      setAccounts(await api.listAccounts());
    } catch {
      /* abaikan: daftar akun hanya tersedia saat backend berjalan */
    }
  }, []);

  useEffect(() => {
    void refreshMe();
    void refreshJobs();
    void refreshAccounts();
  }, [refreshMe, refreshJobs, refreshAccounts]);

  // Polling saldo + riwayat setiap 30 detik saat ada job berjalan.
  useEffect(() => {
    const hasRunning = jobs.some((j) => normaliseStatus(j.status) === 'Berjalan');
    if (!hasRunning) return;
    const t = window.setInterval(() => void refreshJobs(), 5000);
    return () => window.clearInterval(t);
  }, [jobs, refreshJobs]);

  // Polling satu job yang sedang berjalan (tiap 3 detik).
  useEffect(() => {
    if (!activeJob) return;
    const status = normaliseStatus(activeJob.status);
    if (status === 'Selesai' || status === 'Gagal') return;
    const t = window.setInterval(async () => {
      try {
        const j = await api.getJob(activeJob.run_id || activeJob.id);
        setActiveJob(j);
        if (j.log) setJobLog(j.log);
        if (normaliseStatus(j.status) === 'Selesai' || normaliseStatus(j.status) === 'Gagal') {
          void refreshJobs();
          void refreshMe();
        }
      } catch {
        /* polling berhenti diam-diam; pengguna bisa cek Riwayat */
      }
    }, 3000);
    return () => window.clearInterval(t);
  }, [activeJob, refreshJobs, refreshMe]);

  /** Ketuk logo 7 kali dalam 3 detik untuk membuka login admin. */
  const onLogoTap = () => {
    const now = Date.now();
    logoTaps.current = [...logoTaps.current, now].filter((t) => now - t < 3000);
    if (logoTaps.current.length >= 7) {
      logoTaps.current = [];
      void api.adminStatus()
        .then((s) => setAdminNeedsSetup(!s.setup))
        .catch(() => setAdminNeedsSetup(false));
      setShowAdminLogin(true);
    }
  };

  const goPage = (p: Page) => {
    setPage(p);
    setSidebarOpen(false);
  };

  // ---------- Buat Video ----------
  const onVideoChange = async (file: File | undefined) => {
    if (!file) return;
    setVideoFile(file);
    setVideoUrl(URL.createObjectURL(file));
    setVideoUploaded(false);
    setVideoMeta(null);
    setUploading(true);
    setUploadPct(0);
    try {
      await uploadWithProgress('/upload/video', file, setUploadPct);
      setVideoUploaded(true);
      showToast('Video referensi berhasil diunggah');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unggah video gagal');
    } finally {
      setUploading(false);
    }
  };

  const onPhotoChange = async (file: File | undefined) => {
    if (!file) return;
    setPhotoFile(file);
    setPhotoUrl(URL.createObjectURL(file));
    setPhotoUploaded(false);
    setUploading(true);
    setUploadPct(0);
    try {
      await uploadWithProgress('/upload/image', file, setUploadPct);
      setPhotoUploaded(true);
      showToast('Foto karakter berhasil diunggah');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unggah foto gagal');
    } finally {
      setUploading(false);
    }
  };

  const useCharacter = (c: Character) => {
    setPhotoUrl(c.photoDataUrl);
    setPhotoUploaded(false);
    // Ubah data URL karakter menjadi File agar bisa diunggah ulang ke server.
    fetch(c.photoDataUrl)
      .then((r) => r.blob())
      .then((b) => {
        const f = new File([b], `${c.name}.png`, { type: b.type || 'image/png' });
        setPhotoFile(f);
        showToast(`Foto karakter “${c.name}” dipakai`);
      })
      .catch(() => showToast('Gagal memakai foto karakter'));
    setPage('buat');
  };

  const savePhotoInUse = async () => {
    if (!photoFile && !photoUrl) {
      showToast('Belum ada foto yang dipakai');
      return;
    }
    const name = window.prompt('Nama karakter:', 'Karakter Baru');
    if (!name) return;
    try {
      const dataUrl = photoFile ? await fileToDataUrl(photoFile) : photoUrl;
      const c: Character = {
        id: `char-${Date.now()}`,
        name: name.trim(),
        photoDataUrl: dataUrl,
        createdAt: new Date().toISOString(),
      };
      setCharacters((prev) => [c, ...prev]);
      showToast(`Karakter “${c.name}” tersimpan`);
    } catch {
      showToast('Gagal menyimpan karakter');
    }
  };

  const ready = Boolean(videoFile && photoFile && videoUploaded && photoUploaded);
  const checklist = [
    { label: 'Video referensi dipilih', ok: Boolean(videoFile) },
    { label: 'Foto karakter dipilih', ok: Boolean(photoFile) },
    { label: 'Video referensi terunggah ke server', ok: videoUploaded },
    { label: 'Foto karakter terunggah ke server', ok: photoUploaded },
    {
      label: balance === null ? 'Saldo belum diketahui (masuk dulu)' : `Saldo tersedia: ${balance} kredit`,
      ok: balance === null || balance > 0,
    },
  ];

  const runSwap = async () => {
    if (!ready || running) return;
    setRunning(true);
    setJobLog(['Memulai SWAP_PERSON…', 'Mengirim permintaan ke server…']);
    try {
      const job = await api.runJob();
      setActiveJob(job);
      setJobLog((prev) => [...prev, `Job dibuat: ${job.run_id || job.id}`, 'Menunggu proses di server…']);
      setPage('riwayat');
      showToast('Job SWAP_PERSON dimulai');
      void refreshJobs();
    } catch (e) {
      setJobLog((prev) => [...prev, `Gagal: ${e instanceof Error ? e.message : 'tidak diketahui'}`]);
      showToast(e instanceof Error ? e.message : 'Gagal menjalankan job');
    } finally {
      setRunning(false);
    }
  };

  // ---------- Akun ----------
  const doRegisterStart = async () => {
    if (!regEmail.includes('@')) return showToast('Masukkan alamat email yang valid');
    setAuthBusy(true);
    try {
      await api.registerStart(regEmail.trim());
      setRegStep(2);
      showToast('Kode verifikasi dikirim ke email Anda');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Gagal mengirim kode');
    } finally {
      setAuthBusy(false);
    }
  };

  const doRegisterVerify = async () => {
    if (regCode.trim().length < 4) return showToast('Masukkan kode verifikasi');
    setAuthBusy(true);
    try {
      await api.registerVerify(regEmail.trim(), regCode.trim());
      setRegStep(3);
      showToast('Kode benar — buat kata sandi Anda');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Kode salah atau kedaluwarsa');
    } finally {
      setAuthBusy(false);
    }
  };

  const doRegisterComplete = async () => {
    if (regPassword.length < 6) return showToast('Kata sandi minimal 6 karakter');
    if (!regName.trim()) return showToast('Isi nama tampilan');
    setAuthBusy(true);
    try {
      const data = await api.registerComplete(regEmail.trim(), regCode.trim(), regPassword, regName.trim());
      setMe(data);
      setBalance(data.balance ?? data.saldo ?? data.credits ?? null);
      setRegStep(1);
      setRegPassword('');
      setRegCode('');
      await refreshAccounts();
      showToast('Pendaftaran berhasil — selamat datang di Motion Control');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Pendaftaran gagal');
    } finally {
      setAuthBusy(false);
    }
  };

  const doLogin = async () => {
    if (!loginEmail.includes('@') || !loginPassword) return showToast('Isi email dan kata sandi');
    setAuthBusy(true);
    try {
      const data = await api.login(loginEmail.trim(), loginPassword);
      setMe(data);
      setBalance(data.balance ?? data.saldo ?? data.credits ?? null);
      setLoginPassword('');
      await refreshAccounts();
      showToast(`Masuk sebagai ${data.email}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Masuk gagal');
    } finally {
      setAuthBusy(false);
    }
  };

  const doLogout = async () => {
    try {
      await api.logout();
    } catch {
      /* tetap keluar di sisi klien */
    }
    setMe(null);
    setBalance(null);
    showToast('Anda sudah keluar');
  };

  const switchAccount = async (email: string) => {
    try {
      const data = await api.switchAccount(email);
      setMe(data);
      setBalance(data.balance ?? data.saldo ?? data.credits ?? null);
      showToast(`Akun aktif: ${email}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Gagal mengganti akun');
    }
  };

  const deleteSavedAccount = async (email: string) => {
    if (!window.confirm(`Hapus akun tersimpan ${email}? Akun ini tidak bisa dipakai lagi di perangkat ini.`)) return;
    try {
      await api.deleteAccount(email);
    } catch {
      /* hapus dari daftar lokal bila backend belum menyediakan endpoint hapus */
    }
    setAccounts((prev) => prev.filter((a) => a.email !== email));
    if (me?.email === email) {
      setMe(null);
      setBalance(null);
    }
    showToast('Akun tersimpan dihapus');
  };

  // ---------- Karakter ----------
  const saveCharacter = async () => {
    if (!charName.trim()) return showToast('Isi nama karakter');
    if (!charFile) return showToast('Pilih foto karakter dulu');
    try {
      const dataUrl = await fileToDataUrl(charFile);
      const c: Character = {
        id: `char-${Date.now()}`,
        name: charName.trim(),
        photoDataUrl: dataUrl,
        createdAt: new Date().toISOString(),
      };
      setCharacters((prev) => [c, ...prev]);
      setCharName('');
      setCharFile(null);
      showToast(`Karakter “${c.name}” tersimpan`);
    } catch {
      showToast('Gagal menyimpan karakter');
    }
  };

  const renameCharacter = (id: string) => {
    if (!editingCharName.trim()) return showToast('Nama tidak boleh kosong');
    setCharacters((prev) => prev.map((c) => (c.id === id ? { ...c, name: editingCharName.trim() } : c)));
    setEditingCharId('');
    showToast('Nama karakter diubah');
  };

  const deleteCharacter = (c: Character) => {
    if (!window.confirm(`Hapus karakter “${c.name}”? Tindakan ini tidak bisa dibatalkan.`)) return;
    setCharacters((prev) => prev.filter((x) => x.id !== c.id));
    showToast('Karakter dihapus');
  };

  // ---------- Riwayat (turunan) ----------
  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = jobs.filter((j) => {
      const status = normaliseStatus(j.status);
      if (filter !== 'Semua' && status !== filter) return false;
      if (!q) return true;
      const hay = `${j.run_id} ${j.id} ${j.filename ?? ''} ${j.video_filename ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
    list = [...list].sort((a, b) => {
      if (sort === 'nama') return (a.filename ?? a.run_id).localeCompare(b.filename ?? b.run_id);
      const ta = new Date(a.created_at ?? '').getTime() || 0;
      const tb = new Date(b.created_at ?? '').getTime() || 0;
      return sort === 'terbaru' ? tb - ta : ta - tb;
    });
    return list;
  }, [jobs, search, filter, sort]);

  const jobStats = useMemo(() => {
    const sukses = jobs.filter((j) => normaliseStatus(j.status) === 'Selesai').length;
    const gagal = jobs.filter((j) => normaliseStatus(j.status) === 'Gagal').length;
    const kredit = jobs.reduce((s, j) => s + (j.credits_used ?? j.kredit ?? 0), 0);
    return { total: jobs.length, sukses, gagal, kredit };
  }, [jobs]);

  const copyJobId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      showToast('ID job disalin');
    } catch {
      showToast(id);
    }
  };

  const deleteJob = async (job: Job) => {
    const id = job.run_id || job.id;
    if (!window.confirm(`Hapus job ${id}?`)) return;
    try {
      await api.deleteJob(id);
    } catch {
      /* hapus lokal bila backend menolak */
    }
    setJobs((prev) => prev.filter((j) => (j.run_id || j.id) !== id));
    showToast('Job dihapus');
  };

  // ---------- Admin ----------
  const loadAdminData = useCallback(async () => {
    try {
      const [s, acc, jb, ref, lg, sec] = await Promise.all([
        api.adminStats(),
        api.adminAccounts(),
        api.adminJobs(),
        api.adminReferral(),
        api.adminLog(),
        api.adminSecurity(),
      ]);
      setAdminStats(s);
      setAdminAccounts(acc);
      setAdminJobs(jb);
      setAdminReferral(ref);
      setAdminLog(lg);
      setAdminSecurity(sec);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Gagal memuat data admin');
    }
  }, [showToast]);

  useEffect(() => {
    if (isAdmin && page === 'admin') void loadAdminData();
  }, [isAdmin, page, loadAdminData]);

  const doAdminLogin = async () => {
    if (!adminPassword) return showToast('Masukkan kata sandi admin');
    setAdminBusy(true);
    try {
      await api.adminLogin(adminPassword);
      setIsAdmin(true);
      localStorage.setItem('mc_admin', '1');
      setShowAdminLogin(false);
      setAdminPassword('');
      setPage('admin');
      showToast('Masuk sebagai admin');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Kata sandi admin salah');
    } finally {
      setAdminBusy(false);
    }
  };

  const doAdminSetup = async () => {
    if (!setupEmail || !setupAccountPassword || !setupAdminPassword) return showToast('Isi semua kolom setup admin');
    if (setupAdminPassword.length < 8) return showToast('Kata sandi admin minimal 8 karakter');
    if (setupAdminPassword !== setupAdminPassword2) return showToast('Ulangi kata sandi admin tidak sama');
    setAdminBusy(true);
    try {
      await api.adminSetup(setupEmail.trim(), setupAccountPassword, setupAdminPassword);
      setIsAdmin(true);
      localStorage.setItem('mc_admin', '1');
      setShowAdminLogin(false);
      setSetupAccountPassword(''); setSetupAdminPassword(''); setSetupAdminPassword2('');
      setPage('admin');
      showToast('Admin dibuat, masuk sebagai admin');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Setup admin gagal');
    } finally {
      setAdminBusy(false);
    }
  };

  const doAdminLogout = async () => {
    try {
      await api.adminLogout();
    } catch {
      /* abaikan */
    }
    setIsAdmin(false);
    localStorage.removeItem('mc_admin');
    setPage('buat');
    showToast('Keluar dari admin');
  };

  const referralTotals = useMemo(() => {
    return {
      promo: adminReferral.reduce((s, r) => s + r.promo_balance, 0),
      earned: adminReferral.reduce((s, r) => s + r.total_earned, 0),
      invites: adminReferral.reduce((s, r) => s + r.active_invitations, 0),
    };
  }, [adminReferral]);

  const referralFiltered = useMemo(() => {
    const q = refSearch.trim().toLowerCase();
    let list = adminReferral.filter(
      (r) => !q || r.email.toLowerCase().includes(q) || r.referral_code.toLowerCase().includes(q),
    );
    list = [...list].sort((a, b) => {
      if (refSort === 'earned') return b.total_earned - a.total_earned;
      if (refSort === 'invites') return b.active_invitations - a.active_invitations;
      return a.email.localeCompare(b.email);
    });
    return list;
  }, [adminReferral, refSearch, refSort]);

  const exportReferralCsv = () => {
    downloadCsv('referral-motion-control.csv', [
      ['Email', 'Kode Referral', 'Link Undangan', 'Saldo Promo', 'Total Didapat', 'Undangan Aktif'],
      ...referralFiltered.map((r) => [
        r.email,
        r.referral_code,
        r.invite_link,
        String(r.promo_balance),
        String(r.total_earned),
        String(r.active_invitations),
      ]),
    ]);
    showToast('CSV referral diunduh');
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} disalin`);
    } catch {
      showToast(text);
    }
  };

  const activeJobProgress = activeJob?.progress ?? 0;
  const activeJobStatus = activeJob ? normaliseStatus(activeJob.status) : null;

  return (
    <div className="app">
      {sidebarOpen && <div className="overlay" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''} ${sidebarOpen ? 'open' : ''}`}>
        <button type="button" className="logo" onClick={onLogoTap} title="Motion Control">
          <span className="logo-mark">MC</span>
          <span className="logo-text">
            Motion Control
            <small>Buat video karakter</small>
          </span>
        </button>
        <nav className="nav" aria-label="Menu utama">
          {NAV.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`nav-item ${page === n.id ? 'active' : ''}`}
              onClick={() => goPage(n.id)}
            >
              <span className="nav-icon" aria-hidden="true">{n.icon}</span>
              <span className="nav-label">{n.label}</span>
            </button>
          ))}
          {isAdmin && (
            <>
              <div className="nav-section">Admin</div>
              <button
                type="button"
                className={`nav-item ${page === 'admin' ? 'active' : ''}`}
                onClick={() => goPage('admin')}
              >
                <span className="nav-icon" aria-hidden="true">🛡️</span>
                <span className="nav-label">Dashboard Admin</span>
              </button>
            </>
          )}
        </nav>
        <div className="sidebar-foot">
          <div>{me ? `Masuk sebagai ${me.email}` : 'Belum masuk'}</div>
          <div>Saldo: {balance === null ? '—' : `${balance} kredit`}</div>
          <div className="small" style={{ marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setSidebarCollapsed((v) => !v)}>
              {sidebarCollapsed ? '› Buka' : '‹ Tutup'}
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Buka menu">
            ☰
          </button>
          <h1>{PAGE_TITLE[page]}</h1>
          <div className="theme-switch" role="group" aria-label="Tema tampilan">
            {(['system', 'light', 'dark'] as Theme[]).map((t) => (
              <button
                key={t}
                type="button"
                className={theme === t ? 'active' : ''}
                onClick={() => setTheme(t)}
              >
                {t === 'system' ? 'Sistem' : t === 'light' ? 'Terang' : 'Gelap'}
              </button>
            ))}
          </div>
          <button type="button" className="icon-btn" onClick={() => setSidebarCollapsed((v) => !v)} aria-label="Buka/tutup sidebar">
            {sidebarCollapsed ? '›' : '‹'}
          </button>
        </header>

        <main className="content">
          {page === 'buat' && (
            <>
              <div className="grid-2">
                <section className="card">
                  <h2>1. Video Referensi</h2>
                  <p className="muted small">Video gerakan yang akan diikuti karakter baru.</p>
                  <div className="upload-box">
                    <p>📹 Pilih video referensi</p>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={(e) => void onVideoChange(e.target.files?.[0])}
                    />
                  </div>
                  {videoUrl && (
                    <div className="preview">
                      <video
                        src={videoUrl}
                        controls
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget;
                          setVideoMeta({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
                        }}
                      />
                    </div>
                  )}
                  {videoFile && (
                    <p className="small muted" style={{ marginTop: 8 }}>
                      {videoFile.name} • {formatBytes(videoFile.size)}
                      {videoMeta && (
                        <> • {formatDuration(videoMeta.duration)} • {videoMeta.width}×{videoMeta.height}</>
                      )}
                    </p>
                  )}
                </section>

                <section className="card">
                  <h2>2. Foto Karakter</h2>
                  <p className="muted small">Foto wajah/karakter pengganti. Ketuk satu karakter tersimpan untuk mengisi kotak ini.</p>
                  <div className="upload-box">
                    <p>🧑 Pilih foto karakter</p>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => void onPhotoChange(e.target.files?.[0])}
                    />
                  </div>
                  {photoUrl && (
                    <div className="preview">
                      <img src={photoUrl} alt="Foto karakter yang dipakai" />
                    </div>
                  )}
                  {photoFile && <p className="small muted" style={{ marginTop: 8 }}>{photoFile.name} • {formatBytes(photoFile.size)}</p>}
                  <div className="row" style={{ marginTop: 10 }}>
                    <button type="button" className="btn" onClick={() => void savePhotoInUse()} disabled={!photoFile && !photoUrl}>
                      💾 Simpan foto ini sebagai karakter
                    </button>
                  </div>
                  {characters.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <p className="small"><b>Karakter tersimpan — ketuk untuk memakai:</b></p>
                      <div className="chip-row">
                        {characters.map((c) => (
                          <button key={c.id} type="button" className="chip" onClick={() => useCharacter(c)}>
                            {c.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>

              {uploading && (
                <section className="card">
                  <p>Mengunggah… {uploadPct}%</p>
                  <div className="progress"><div style={{ width: `${uploadPct}%` }} /></div>
                </section>
              )}

              <section className="card">
                <h2>Kesiapan</h2>
                <ul className="checklist">
                  {checklist.map((c) => (
                    <li key={c.label} className={c.ok ? 'ok' : 'no'}>
                      {c.ok ? '✅' : '⬜'} {c.label}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn primary btn-block"
                  disabled={!ready || running}
                  onClick={() => void runSwap()}
                >
                  {running ? 'Memulai…' : '▶ Jalankan SWAP_PERSON'}
                </button>
                {!ready && <p className="small muted">Tombol aktif setelah video dan foto terunggah.</p>}
              </section>

              {activeJob && (
                <section className="card">
                  <h2>Progres Job</h2>
                  <div className="row space-between">
                    <span><b>ID:</b> {activeJob.run_id || activeJob.id}</span>
                    {activeJobStatus && <span className={`badge ${activeJobStatus === 'Selesai' ? 'selesai' : activeJobStatus === 'Gagal' ? 'gagal' : 'berjalan'}`}>{activeJobStatus}</span>}
                  </div>
                  <div className="progress" style={{ marginTop: 10 }}>
                    <div style={{ width: `${Math.min(100, Math.max(0, activeJobProgress))}%` }} />
                  </div>
                  <p className="small muted">{activeJobProgress}%</p>
                  <div className="log">{jobLog.join('\n') || 'Menunggu log…'}</div>
                  {activeJobStatus === 'Selesai' && (
                    <div className="row" style={{ marginTop: 10 }}>
                      <a className="btn success" href={api.jobDownloadUrl(activeJob.run_id || activeJob.id)}>⬇ Unduh Hasil</a>
                      <button type="button" className="btn" onClick={() => goPage('riwayat')}>Lihat di Riwayat</button>
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {page === 'riwayat' && (
            <>
              <section className="card">
                <div className="grid-3">
                  <div className="stat"><b>{jobStats.total}</b><span>Total job</span></div>
                  <div className="stat"><b>{jobStats.sukses} / {jobStats.total || 0}</b><span>Berhasil</span></div>
                  <div className="stat"><b>{jobStats.kredit}</b><span>Kredit terpakai</span></div>
                </div>
              </section>
              <section className="card">
                <div className="row">
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 160 }}
                    placeholder="Cari nama file atau ID job…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <select className="input" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
                    <option value="terbaru">Terbaru</option>
                    <option value="terlama">Terlama</option>
                    <option value="nama">Nama A–Z</option>
                  </select>
                  <button type="button" className="btn" onClick={() => void refreshJobs()}>⟳ Muat ulang</button>
                </div>
                <div className="chip-row" style={{ marginTop: 10 }}>
                  {(['Semua', 'Berjalan', 'Selesai', 'Gagal'] as const).map((f) => (
                    <button key={f} type="button" className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              </section>
              {filteredJobs.length === 0 ? (
                <section className="card"><p className="muted">Belum ada job. Buat video pertama Anda di halaman Buat Video.</p></section>
              ) : (
                <section className="card">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>Job</th><th>Status</th><th>Dibuat</th><th>Aksi</th></tr>
                      </thead>
                      <tbody>
                        {filteredJobs.map((j) => {
                          const id = j.run_id || j.id;
                          const st = normaliseStatus(j.status);
                          return (
                            <tr key={id}>
                              <td>
                                <b>{j.filename ?? j.video_filename ?? id}</b>
                                <div className="small muted">{id}</div>
                                {j.error && <div className="small" style={{ color: 'var(--danger)' }}>{j.error}</div>}
                              </td>
                              <td>
                                <span className={`badge ${st === 'Selesai' ? 'selesai' : st === 'Gagal' ? 'gagal' : st === 'Menunggu' ? 'menunggu' : 'berjalan'}`}>{st}</span>
                                {typeof j.progress === 'number' && st === 'Berjalan' && <div className="small muted">{j.progress}%</div>}
                              </td>
                              <td>{formatDate(j.created_at)}</td>
                              <td>
                                <div className="row">
                                  <button type="button" className="btn" onClick={() => void copyJobId(id)}>Salin ID</button>
                                  {st === 'Selesai' && <a className="btn success" href={api.jobDownloadUrl(id)}>Unduh</a>}
                                  <button type="button" className="btn danger" onClick={() => void deleteJob(j)}>Hapus</button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'akun' && (
            <>
              <section className="card">
                <h2>Saldo</h2>
                {me ? (
                  <>
                    <div className="stat" style={{ marginBottom: 10 }}>
                      <b>{balance === null ? '—' : `${balance} kredit`}</b>
                      <span>{me.display_name ?? me.displayName ?? me.email}</span>
                    </div>
                    <p className="muted small">Email: {me.email}</p>
                    <div className="row">
                      <button type="button" className="btn" onClick={() => void refreshMe()}>⟳ Perbarui saldo</button>
                      <button type="button" className="btn danger" onClick={() => void doLogout()}>Keluar</button>
                    </div>
                  </>
                ) : (
                  <p className="muted">Anda belum masuk. Daftar atau masuk di bawah ini.</p>
                )}
              </section>

              {!me && (
                <>
                  <section className="card">
                    <h2>Daftar Akun Baru</h2>
                    <p className="small muted">Langkah {regStep} dari 3: email → kode → kata sandi & nama tampilan.</p>
                    {regStep === 1 && (
                      <>
                        <label className="field"><span>Email</span>
                          <input className="input" type="email" placeholder="nama@email.com" value={regEmail} onChange={(e) => setRegEmail(e.target.value)} />
                        </label>
                        <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterStart()}>Kirim Kode</button>
                      </>
                    )}
                    {regStep === 2 && (
                      <>
                        <p className="small">Kode dikirim ke <b>{regEmail}</b>.</p>
                        <label className="field"><span>Kode verifikasi</span>
                          <input className="input" inputMode="numeric" placeholder="123456" value={regCode} onChange={(e) => setRegCode(e.target.value)} />
                        </label>
                        <div className="row">
                          <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterVerify()}>Verifikasi Kode</button>
                          <button type="button" className="btn" onClick={() => setRegStep(1)}>Ubah email</button>
                        </div>
                      </>
                    )}
                    {regStep === 3 && (
                      <>
                        <label className="field"><span>Nama tampilan</span>
                          <input className="input" placeholder="Nama Anda" value={regName} onChange={(e) => setRegName(e.target.value)} />
                        </label>
                        <label className="field"><span>Kata sandi (minimal 6 karakter)</span>
                          <input className="input" type="password" value={regPassword} onChange={(e) => setRegPassword(e.target.value)} />
                        </label>
                        <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterComplete()}>Buat Akun</button>
                      </>
                    )}
                  </section>

                  <section className="card">
                    <h2>Masuk</h2>
                    <label className="field"><span>Email</span>
                      <input className="input" type="email" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} />
                    </label>
                    <label className="field"><span>Kata sandi</span>
                      <input className="input" type="password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
                    </label>
                    <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doLogin()}>Masuk</button>
                  </section>
                </>
              )}

              {accounts.length > 0 && (
                <section className="card">
                  <h2>Akun Tersimpan</h2>
                  <p className="small muted">Ketuk akun untuk mengganti akun aktif.</p>
                  {accounts.map((a) => (
                    <div key={a.email} className="row space-between" style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                      <div>
                        <b>{a.display_name ?? a.displayName ?? a.email}</b>
                        <div className="small muted">{a.email}{me?.email === a.email ? ' • aktif' : ''}</div>
                      </div>
                      <div className="row">
                        <button type="button" className="btn" disabled={me?.email === a.email} onClick={() => void switchAccount(a.email)}>Pakai</button>
                        <button type="button" className="btn danger" onClick={() => void deleteSavedAccount(a.email)}>Hapus</button>
                      </div>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}

          {page === 'karakter' && (
            <>
              <section className="card">
                <h2>Simpan Karakter Baru</h2>
                <label className="field"><span>Nama karakter</span>
                  <input className="input" placeholder="Contoh: Budi" value={charName} onChange={(e) => setCharName(e.target.value)} />
                </label>
                <label className="field"><span>Foto karakter</span>
                  <input className="input" type="file" accept="image/*" onChange={(e) => setCharFile(e.target.files?.[0] ?? null)} />
                </label>
                {charFile && <p className="small muted">{charFile.name} • {formatBytes(charFile.size)}</p>}
                <button type="button" className="btn primary" onClick={() => void saveCharacter()}>💾 Simpan Karakter</button>
              </section>
              {characters.length === 0 ? (
                <section className="card"><p className="muted">Belum ada karakter tersimpan.</p></section>
              ) : (
                <section className="card">
                  <h2>Karakter Tersimpan ({characters.length})</h2>
                  <p className="small muted">Ketuk foto/nama untuk memakai karakter di Buat Video.</p>
                  <div className="char-grid">
                    {characters.map((c) => (
                      <div key={c.id} className="char-card">
                        <button type="button" style={{ border: 0, padding: 0, background: 'none', width: '100%' }} onClick={() => useCharacter(c)} title={`Pakai ${c.name}`}>
                          <img src={c.photoDataUrl} alt={c.name} />
                        </button>
                        <div className="char-body">
                          {editingCharId === c.id ? (
                            <>
                              <input className="input" value={editingCharName} onChange={(e) => setEditingCharName(e.target.value)} />
                              <div className="row" style={{ marginTop: 6 }}>
                                <button type="button" className="btn" onClick={() => renameCharacter(c.id)}>Simpan</button>
                                <button type="button" className="btn" onClick={() => setEditingCharId('')}>Batal</button>
                              </div>
                            </>
                          ) : (
                            <>
                              <b>{c.name}</b>
                              <div className="small muted">{formatDate(c.createdAt)}</div>
                              <div className="row" style={{ marginTop: 6 }}>
                                <button type="button" className="btn" onClick={() => { setEditingCharId(c.id); setEditingCharName(c.name); }}>Ubah nama</button>
                                <button type="button" className="btn danger" onClick={() => deleteCharacter(c)}>Hapus</button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'panduan' && (
            <>
              <section className="card">
                <h2>Cara Menggunakan Motion Control</h2>
                <ol className="steps">
                  <li><b>Daftar atau masuk</b> di halaman Akun dengan email Anda (email → kode → kata sandi).</li>
                  <li><b>Siapkan video referensi</b> — video berisi gerakan yang ingin ditiru.</li>
                  <li><b>Siapkan foto karakter</b> — foto wajah/karakter pengganti, atau pilih dari Karakter tersimpan.</li>
                  <li><b>Jalankan SWAP_PERSON</b> di halaman Buat Video setelah semua checklist tercentang.</li>
                  <li><b>Pantau progres</b> di halaman yang sama, lalu <b>unduh hasilnya</b> di Riwayat &amp; Hasil.</li>
                </ol>
              </section>
              <section className="card">
                <h2>Pertanyaan Umum</h2>
                <details className="faq-item"><summary>Berapa lama proses video?</summary><p>Tergantung durasi dan antrean server. Progres dan log job ditampilkan selama proses berjalan; Anda bisa menutup halaman dan mengeceknya lagi di Riwayat.</p></details>
                <details className="faq-item"><summary>Format apa yang didukung?</summary><p>Video referensi: MP4, MOV, atau WebM. Foto karakter: JPG atau PNG, sebaiknya wajah terlihat jelas dan pencahayaan cukup.</p></details>
                <details className="faq-item"><summary>Berapa kredit yang dipakai per video?</summary><p>Biaya dihitung sebelum job dijalankan dan ditampilkan di saldo Anda. Job tidak dimulai bila saldo tidak mencukupi.</p></details>
                <details className="faq-item"><summary>Di mana hasil video saya?</summary><p>Di halaman Riwayat &amp; Hasil, pada baris job yang berstatus Selesai — ketuk tombol Unduh.</p></details>
                <details className="faq-item"><summary>Apakah foto karakter saya tersimpan?</summary><p>Ya, karakter yang Anda simpan tersimpan di perangkat ini dan bisa dipakai ulang dengan satu ketukan di Buat Video.</p></details>
                <details className="faq-item"><summary>Saya gagal masuk — apa yang harus dilakukan?</summary><p>Periksa kembali email dan kata sandi, lalu coba lagi. Bila lupa kata sandi, daftar ulang dengan email yang sama tidak akan menggantikan akun lama; hubungi pengelola aplikasi.</p></details>
              </section>
            </>
          )}

          {page === 'admin' && isAdmin && (
            <>
              <div className="tabs" role="tablist">
                {ADMIN_TABS.map((t) => (
                  <button key={t.id} type="button" className={`tab ${adminTab === t.id ? 'active' : ''}`} onClick={() => setAdminTab(t.id)}>
                    {t.label}
                  </button>
                ))}
                <button type="button" className="btn" onClick={() => void loadAdminData()}>⟳ Muat ulang</button>
                <button type="button" className="btn danger" onClick={() => void doAdminLogout()}>Keluar Admin</button>
              </div>

              {adminTab === 'statistik' && (
                <section className="card">
                  <h2>Statistik</h2>
                  {adminStats ? (
                    <>
                      <div className="grid-3">
                        <div className="stat"><b>{adminStats.total_jobs}</b><span>Total job</span></div>
                        <div className="stat"><b>{adminStats.successful_jobs}</b><span>Berhasil</span></div>
                        <div className="stat"><b>{adminStats.failed_jobs}</b><span>Gagal</span></div>
                        <div className="stat"><b>{adminStats.running_jobs}</b><span>Berjalan</span></div>
                        <div className="stat"><b>{adminStats.credits_used}</b><span>Kredit terpakai</span></div>
                        <div className="stat"><b>{adminStats.account_count}</b><span>Jumlah akun</span></div>
                        <div className="stat"><b>{adminStats.success_rate}%</b><span>Tingkat keberhasilan</span></div>
                        <div className="stat"><b>{adminStats.balance}</b><span>Saldo total</span></div>
                      </div>
                      <h3 style={{ marginTop: 16 }}>Aktivitas 7 hari terakhir</h3>
                      <div className="bar-chart">
                        {adminStats.activity_7d.map((d) => {
                          const max = Math.max(1, ...adminStats.activity_7d.map((x) => x.count));
                          return (
                            <div key={d.date} className="bar-wrap" title={`${d.date}: ${d.count} job`}>
                              <div className="bar" style={{ height: `${Math.round((d.count / max) * 90)}px`, width: '100%' }} />
                              <small>{d.date.slice(5)}</small>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : <p className="muted">Memuat statistik…</p>}
                </section>
              )}

              {adminTab === 'akun' && (
                <section className="card">
                  <h2>Akun Pengguna</h2>
                  <div className="chip-row" style={{ marginBottom: 10 }}>
                    {(['semua', 'aktif', 'nonaktif'] as const).map((f) => (
                      <button key={f} type="button" className={`chip ${adminAccountFilter === f ? 'active' : ''}`} onClick={() => setAdminAccountFilter(f)}>
                        {f === 'semua' ? 'Semua' : f === 'aktif' ? 'Aktif' : 'Nonaktif'}
                      </button>
                    ))}
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Email</th><th>Saldo</th><th>Status</th><th>Aksi</th></tr></thead>
                      <tbody>
                        {adminAccounts
                          .filter((a) => adminAccountFilter === 'semua' || (adminAccountFilter === 'aktif' ? a.is_active !== false : a.is_active === false))
                          .map((a) => (
                            <tr key={a.email}>
                              <td><b>{a.email}</b><div className="small muted">{a.display_name ?? a.displayName ?? '—'}</div></td>
                              <td>{a.balance ?? a.saldo ?? a.credits ?? '—'}</td>
                              <td>{a.is_active === false ? 'Nonaktif' : 'Aktif'}</td>
                              <td>
                                <div className="row">
                                  <button type="button" className="btn" onClick={async () => { await api.adminRefreshBalance(a.email); showToast('Saldo diperbarui'); void loadAdminData(); }}>Perbarui saldo</button>
                                  <button type="button" className="btn" onClick={async () => { await api.adminToggleAccount(a.email, a.is_active === false); showToast('Status akun diubah'); void loadAdminData(); }}>
                                    {a.is_active === false ? 'Aktifkan' : 'Nonaktifkan'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {adminTab === 'job' && (
                <section className="card">
                  <h2>Semua Job</h2>
                  <input className="input" placeholder="Cari email, nama file, atau ID job…" value={adminJobSearch} onChange={(e) => setAdminJobSearch(e.target.value)} />
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table>
                      <thead><tr><th>ID</th><th>Status</th><th>Dibuat</th><th>Aksi</th></tr></thead>
                      <tbody>
                        {adminJobs
                          .filter((j) => !adminJobSearch.trim() || `${j.run_id} ${j.id} ${j.filename ?? ''}`.toLowerCase().includes(adminJobSearch.toLowerCase()))
                          .map((j) => {
                            const id = j.run_id || j.id;
                            const st = normaliseStatus(j.status);
                            return (
                              <tr key={id}>
                                <td><b>{j.filename ?? j.video_filename ?? id}</b><div className="small muted">{id}</div></td>
                                <td><span className={`badge ${st === 'Selesai' ? 'selesai' : st === 'Gagal' ? 'gagal' : 'berjalan'}`}>{st}</span></td>
                                <td>{formatDate(j.created_at)}</td>
                                <td>
                                  <div className="row">
                                    {st === 'Selesai' && <a className="btn" href={api.jobDownloadUrl(id)}>Lihat hasil</a>}
                                    <button type="button" className="btn danger" onClick={async () => { if (window.confirm(`Hapus job ${id}?`)) { await api.adminDeleteJob(id); showToast('Job dihapus'); void loadAdminData(); } }}>Hapus</button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {adminTab === 'referral' && (
                <section className="card">
                  <h2>Referral (Tampilan Saja)</h2>
                  <p className="small muted">Data referral hanya untuk dilihat. Tidak ada fitur penarikan di halaman ini.</p>
                  <div className="grid-3" style={{ marginBottom: 12 }}>
                    <div className="stat"><b>{referralTotals.promo}</b><span>Total saldo promo</span></div>
                    <div className="stat"><b>{referralTotals.earned}</b><span>Total didapat</span></div>
                    <div className="stat"><b>{referralTotals.invites}</b><span>Undangan aktif</span></div>
                  </div>
                  <div className="row">
                    <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="Cari email atau kode referral…" value={refSearch} onChange={(e) => setRefSearch(e.target.value)} />
                    <select className="input" style={{ width: 'auto' }} value={refSort} onChange={(e) => setRefSort(e.target.value as typeof refSort)}>
                      <option value="email">Urut: Email</option>
                      <option value="earned">Urut: Total didapat</option>
                      <option value="invites">Urut: Undangan aktif</option>
                    </select>
                    <button type="button" className="btn" onClick={exportReferralCsv}>⬇ Ekspor CSV</button>
                  </div>
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table>
                      <thead><tr><th>Akun</th><th>Kode / Link</th><th>Saldo Promo</th><th>Total Didapat</th><th>Undangan Aktif</th></tr></thead>
                      <tbody>
                        {referralFiltered.map((r) => (
                          <tr key={r.email}>
                            <td><b>{r.email}</b><div className="small muted">{r.display_name ?? ''}</div></td>
                            <td>
                              <div><code>{r.referral_code}</code> <button type="button" className="btn" onClick={() => void copyText(r.referral_code, 'Kode referral')}>Salin</button></div>
                              <div className="small"><a href={r.invite_link} target="_blank" rel="noreferrer">{r.invite_link}</a> <button type="button" className="btn" onClick={() => void copyText(r.invite_link, 'Link undangan')}>Salin link</button></div>
                            </td>
                            <td>{r.promo_balance}</td>
                            <td>{r.total_earned}</td>
                            <td>{r.active_invitations}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {referralFiltered.length === 0 && <p className="muted">Tidak ada data referral.</p>}
                </section>
              )}

              {adminTab === 'log' && (
                <section className="card">
                  <h2>Log</h2>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Waktu</th><th>Jenis</th><th>Pesan</th></tr></thead>
                      <tbody>
                        {adminLog.map((l, i) => (
                          <tr key={l.id ?? i}>
                            <td>{formatDate(l.time ?? l.created_at)}</td>
                            <td>{l.type}</td>
                            <td>{l.message}{l.email ? ` (${l.email})` : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {adminLog.length === 0 && <p className="muted">Belum ada catatan log.</p>}
                </section>
              )}

              {adminTab === 'keamanan' && (
                <section className="card">
                  <h2>Keamanan</h2>
                  {adminSecurity ? (
                    <div className="grid-3">
                      <div className="stat"><b>{adminSecurity.failed_logins}</b><span>Percobaan masuk gagal</span></div>
                      <div className="stat"><b>{adminSecurity.active_sessions}</b><span>Sesi aktif</span></div>
                      <div className="stat"><b>{adminSecurity.last_login ?? '—'}</b><span>Masuk terakhir</span></div>
                    </div>
                  ) : <p className="muted">Memuat info keamanan…</p>}
                  <h3 style={{ marginTop: 16 }}>Ubah Kata Sandi Admin</h3>
                  <label className="field"><span>Kata sandi lama</span>
                    <input className="input" type="password" value={oldAdminPassword} onChange={(e) => setOldAdminPassword(e.target.value)} />
                  </label>
                  <label className="field"><span>Kata sandi baru</span>
                    <input className="input" type="password" value={newAdminPassword} onChange={(e) => setNewAdminPassword(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      if (newAdminPassword.length < 6) return showToast('Kata sandi baru minimal 6 karakter');
                      try {
                        await api.adminChangePassword(oldAdminPassword, newAdminPassword);
                        setOldAdminPassword('');
                        setNewAdminPassword('');
                        showToast('Kata sandi admin diubah');
                      } catch (e) {
                        showToast(e instanceof Error ? e.message : 'Gagal mengubah kata sandi');
                      }
                    }}
                  >
                    Ubah Kata Sandi
                  </button>
                  <div style={{ marginTop: 16 }}>
                    <h3>Cabut Sesi Admin Lain</h3>
                    <p className="small muted">Mengakhiri semua sesi admin lain yang sedang aktif.</p>
                    <button
                      type="button"
                      className="btn danger"
                      onClick={async () => {
                        if (!window.confirm('Cabut semua sesi admin lain?')) return;
                        try {
                          await api.adminRevokeSessions();
                          showToast('Sesi admin lain dicabut');
                        } catch (e) {
                          showToast(e instanceof Error ? e.message : 'Gagal mencabut sesi');
                        }
                      }}
                    >
                      Cabut Sesi Lain
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Navigasi bawah">
        {NAV.map((n) => (
          <button key={n.id} type="button" className={page === n.id ? 'active' : ''} onClick={() => goPage(n.id)}>
            <span className="nav-icon" aria-hidden="true">{n.icon}</span>
            {n.label}
          </button>
        ))}
      </nav>

      {showAdminLogin && (
        <div className="modal-backdrop" onClick={() => setShowAdminLogin(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Masuk admin">
            {adminNeedsSetup ? (
              <>
                <h2>Buat Admin Pertama Kali</h2>
                <p className="small muted">Buktikan kamu pemilik aplikasi dengan email dan kata sandi akun yang sudah tersimpan, lalu buat kata sandi admin baru.</p>
                <label className="field"><span>Email akun tersimpan</span>
                  <input className="input" type="email" value={setupEmail} onChange={(e) => setSetupEmail(e.target.value)} />
                </label>
                <label className="field"><span>Kata sandi akun itu</span>
                  <input className="input" type="password" value={setupAccountPassword} onChange={(e) => setSetupAccountPassword(e.target.value)} />
                </label>
                <label className="field"><span>Kata sandi admin baru (min. 8 karakter)</span>
                  <input className="input" type="password" value={setupAdminPassword} onChange={(e) => setSetupAdminPassword(e.target.value)} />
                </label>
                <label className="field"><span>Ulangi kata sandi admin</span>
                  <input className="input" type="password" value={setupAdminPassword2} onChange={(e) => setSetupAdminPassword2(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void doAdminSetup(); }} />
                </label>
                <div className="row">
                  <button type="button" className="btn primary" disabled={adminBusy} onClick={() => void doAdminSetup()}>Buat admin &amp; masuk</button>
                  <button type="button" className="btn" onClick={() => setShowAdminLogin(false)}>Batal</button>
                </div>
              </>
            ) : (
              <>
                <h2>Masuk Admin</h2>
                <p className="small muted">Halaman ini hanya untuk pemilik aplikasi.</p>
                <label className="field"><span>Kata sandi admin</span>
                  <input
                    className="input"
                    type="password"
                    autoFocus
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void doAdminLogin(); }}
                  />
                </label>
                <div className="row">
                  <button type="button" className="btn primary" disabled={adminBusy} onClick={() => void doAdminLogin()}>Masuk</button>
                  <button type="button" className="btn" onClick={() => setShowAdminLogin(false)}>Batal</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
