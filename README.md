# Motion Control — Full-Stack TypeScript

Website full-stack untuk mengganti orang di video (job `VIDEO_TOOL_KIND_SWAP_PERSON`).
Salinan baru yang dibangun ulang dalam TypeScript — **tanpa Python sama sekali**.
Branding di semua tampilan adalah **Motion Control**; tidak ada kata nama layanan
asal di UI.

## Arsitektur: mesin di tengah

```
Browser (React + Vite)  ── /api saja ──►  Backend (Express + TypeScript)
                                            │  token hanya di server (SQLite, terenkripsi AES-256-GCM)
                                            └──► Layanan video (api.hubitos.ai)
```

Browser **tidak pernah** memanggil layanan video langsung dan **tidak pernah**
menerima token atau password. Semua token/password hanya tersimpan di server,
di database SQLite backend, terenkripsi.

## Teknologi

| Lapisan  | Teknologi |
|----------|-----------|
| Frontend | React 18 + Vite 5 + TypeScript (port dev 5173, proxy `/api` → `http://localhost:8000`) |
| Backend  | Node.js 24 + Express 5 + TypeScript, SQLite via `node:sqlite` (tanpa dependensi native) |
| Database | SQLite `backend/data/motion-control.db` — tabel: `accounts`, `web_sessions`, `jobs`, `characters`, `uploads`, `billing_snapshots`, `admin_sessions`, `admin_logs`, `settings`, `pending_registrations` |
| Upload   | Multipart (multer) ke `backend/uploads/`, hasil video ke `backend/hasil_output/hasil_<run_id>.mp4` |

## Cara menjalankan

```bash
# 1. Install semua dependensi
npm run install:all

# 2. Jalankan backend (terminal 1) — port 8000
npm run dev:backend

# 3. Jalankan frontend (terminal 2) — http://localhost:5173
npm run dev:frontend
```

Mode produksi (satu proses, backend menyajikan hasil build frontend):

```bash
npm run build
npm start
# Buka http://localhost:8000
```

Variabel lingkungan (opsional):

- `PORT` — port backend, default `8000`
- `MOTION_CONTROL_SECRET` — kunci enkripsi 32-byte (hex/base64/utf8) untuk
  token/password tersimpan. Kalau tidak diisi, backend membuat
  `backend/data/secret.key` sekali dan tidak pernah meng-commit-nya.
  **Jangan pernah membagikan kunci ini.**

## Fitur pengguna

- **Buat Video** — upload video referensi + foto karakter (pratinjau, info
  durasi/resolusi/ukuran, progres upload), daftar kesiapan, tombol
  **Jalankan SWAP_PERSON** (aktif hanya kalau video+foto siap), progres job
  dan log polling.
- **Riwayat & Hasil** — cari, urutkan, saring Semua/Berjalan/Selesai/Gagal,
  salin ID job, hapus job, unduh hasil.
- **Akun & Saldo** — daftar (email → kode verifikasi → kata sandi/nama),
  login, ganti akun, hapus akun tersimpan, cek saldo (segar otomatis).
- **Karakter** — simpan foto dengan nama, ganti nama, hapus dengan konfirmasi.
  Di Buat Video, ketuk sekali untuk mengisi kotak foto; foto yang sedang
  dipakai bisa disimpan jadi karakter. *Catatan: di salinan ini karakter
  disimpan di browser (localStorage); backend sudah menyediakan CRUD
  `/api/characters` untuk penyimpanan server.*
- **Panduan** — langkah-langkah dan FAQ.
- Menu samping bisa buka/tutup (drawer di HP), navigasi bawah di HP,
  tema Sistem/Terang/Gelap tersimpan, tampilan HP ringkas dan rapat.

## Dashboard admin (tersembunyi)

Menu admin **tidak kelihatan** untuk pengguna biasa. Cara buka: ketuk logo
**Motion Control 7 kali** di menu samping, lalu login dengan kata sandi admin.

- **Setup pertama kali:** buktikan kepemilikan akun tersimpan (email +
  kata sandi akun itu), lalu buat kata sandi admin (min. 8 karakter).
- **Keamanan:** 5 kali kata sandi salah → kunci 15 menit (dengan jeda tiap
  percobaan), sesi admin maksimal 6 jam, akun pemilik dilindungi dari
  penonaktifan/penghapusan.
- **Tab admin:** Statistik (total/berhasil/gagal/berjalan, kredit, saldo,
  grafik 7 hari), Akun (saldo, segarkan saldo, aktif/nonaktif), Job (semua
  job, cari, hapus), **Referral** (hanya tampil, per akun), Log, Keamanan
  (login gagal, sesi aktif, ganti kata sandi admin, cabut sesi lain).

**Referral hanya tampilan di admin.** Tidak ada halaman Referral untuk
pengguna biasa, tidak ada penarikan, tidak ada Bonus Akun, dan tidak ada
Tambah Saldo.

## Endpoint layanan video (ditulis lengkap)

Backend memanggil endpoint berikut dari server, dengan header
`authorization: Bearer <accessToken>`, `x-device-token`, `connect-protocol-version: 1`,
`Accept-Language: id`, `Referer: https://app.hubitos.ai/`, `Origin: https://app.hubitos.ai`:

- `https://api.hubitos.ai/hubitos.api.v1.AuthService/StartEmailRegistration`
- `https://api.hubitos.ai/hubitos.api.v1.AuthService/VerifyEmailRegistration`
- `https://api.hubitos.ai/hubitos.api.v1.AuthService/RegisterWithEmail`
- `https://api.hubitos.ai/hubitos.api.v1.AuthService/LoginWithEmail`
- `https://api.hubitos.ai/hubitos.api.v1.AuthService/RefreshToken`
- `https://api.hubitos.ai/hubitos.api.v1.AuthService/Me`
- `https://api.hubitos.ai/hubitos.api.v1.BillingService/GetBillingSummary`
- `https://api.hubitos.ai/hubitos.api.v1.DriveService/PresignUpload`
- `https://api.hubitos.ai/hubitos.api.v1.DriveService/CommitUpload`
- `https://api.hubitos.ai/hubitos.api.v1.VideoStudioService/SavePresenterProfile`
- `https://api.hubitos.ai/hubitos.api.v1.VideoToolService/QuoteVideoTool`
- `https://api.hubitos.ai/hubitos.api.v1.VideoToolService/StartVideoTool`
- `https://api.hubitos.ai/hubitos.api.v1.VideoToolService/GetVideoTool`
- `https://api.hubitos.ai/hubitos.api.v1.ReferralService/GetReferralSummary`

Alur job: `Me` → `GetBillingSummary` → upload ke Drive/R2 (`PresignUpload` →
PUT → `CommitUpload`) → `SavePresenterProfile` → `QuoteVideoTool` (tolak
kalau saldo < quote) → `StartVideoTool` → polling `GetVideoTool` tiap 10
detik, maks 20 menit → unduh hasil. Token di-refresh otomatis saat 401/403,
dengan fallback login ulang.

Alur daftar: `VerifyEmailRegistration` mengembalikan tiket pendaftaran;
tiket itu disimpan terenkripsi di server (tabel `pending_registrations`)
dan dipakai `RegisterWithEmail` sebagai `registrationTicket` — kode
verifikasi saja tidak cukup.

## API internal aplikasi ini (`/api`)

Auth: `POST /api/auth/register-start|register-verify|register-complete|login|logout`,
`GET /api/auth/me|accounts`, `POST /api/auth/switch-account`,
`DELETE /api/auth/accounts/:email`. Billing: `GET /api/billing`. Media:
`POST /api/upload/video|image`, `GET /api/media`, `POST /api/media/reset`.
Job: `POST /api/jobs/run`, `GET /api/jobs|/api/jobs/:id|/api/jobs/:id/download`,
`DELETE /api/jobs/:id`. Karakter: `GET|POST|PATCH|DELETE /api/characters`.
Admin: `POST /api/admin/setup|login|logout`, `GET /api/admin/status|overview|accounts|jobs|referrals|logs|security`,
`POST /api/admin/change-password|revoke-other-sessions|accounts/:email/disable|accounts/:email/refresh-balance`,
`DELETE /api/admin/jobs/:id`.

Sesi web memakai cookie HttpOnly `mc_session`; sesi admin memakai cookie
HttpOnly terpisah `mc_admin`. Tidak ada balasan API yang mengembalikan
token atau password.

## Yang sengaja tidak ada

Tidak ada pendaftaran akun massal, tidak ada modul inbox sementara, tidak
ada alur bonus otomatis, tidak ada Tambah Saldo, dan tidak ada token,
password, atau kunci asli di dalam kode. Pengujian end-to-end ke layanan
video (daftar/login/upload/job) membutuhkan akun dan saldo asli, dan belum
dites di salinan ini.
