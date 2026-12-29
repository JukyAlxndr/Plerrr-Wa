# Juky AI Personal Assistant

Bot WhatsApp pribadi berbasis AI menggunakan **Node.js**, **Baileys v7**, **Multi-Provider AI (Gratis: Google Gemini, Groq, OpenRouter, Ollama lokal — atau OpenAI)**, **SQLite (`node:sqlite`)**, dan **Express 5** dengan dashboard web modern mode gelap (dark mode).

Asisten ini membalas pesan WhatsApp pribadi secara otomatis ketika pemilik akun sedang tidur atau sibuk, dengan identitas AI yang transparan, sistem **whitelist (nomor pengecualian)** yang berjalan *sebelum* AI memproses pesan, **Takeover Mode**, notifikasi pesan mendesak yang jujur, serta memory percakapan terpisah per kontak.

---

## Fitur Utama

1. **AI Auto-Reply Transparan** — Bahasa Indonesia santai dan natural, selalu memperkenalkan diri sebagai AI Assistant milik Juky, jujur bila ditanya apakah sedang berbicara dengan AI, serta tidak mengarang fakta pribadi pemilik akun.
2. **Nomor Pengecualian / Whitelist (Wajib)** — Nomor yang masuk daftar whitelist (Dosen, Keluarga, Atasan, Klien, dll.) **tidak akan menerima balasan otomatis** dan **tidak diproses oleh OpenAI API**. Mendukung normalisasi nomor Indonesia (`08...`, `+62...`, `62...`) dan Baileys v7 Linked Identity (`@lid`).
3. **Dashboard Web Dark Mode** — Pantau status WhatsApp (+ scan QR langsung di browser), tombol ON/OFF AI, statistik & grafik 7 hari, riwayat chat per kontak, CRUD whitelist + tester nomor, pengaturan kepribadian AI, pengaturan OpenAI API (API key ter-masking, tidak pernah diekspos ke frontend), notifikasi penting, dan log aktivitas real-time (SSE).
4. **Takeover Mode** — Saat pemilik membalas manual di WhatsApp, AI otomatis berhenti membalas kontak tersebut (default **30 menit**, bisa diatur). Tersedia tombol **Resume AI** dan countdown waktu tersisa.
5. **Notifikasi Pesan Penting** — Deteksi urgensi (heuristic + klasifikasi AI terstruktur) lalu kirim alert WhatsApp ke `OWNER_NUMBER` (atau self-chat). Sistem **tidak pernah mengklaim pesan sudah diteruskan** kecuali WhatsApp benar-benar mengonfirmasi pengiriman.
6. **Command WhatsApp (Khusus Owner)** — `!ai on`, `!ai off`, `!ai status`, `!takeover [nomor]`, `!resume [nomor]`, `!reset [nomor]`, dan `!help`.
7. **Memory Terisolasi & Persisten** — Disimpan di SQLite (`data/assistant.db`), terpisah ketat per kontak (`contact_id`), tahan restart, dan bisa direset per kontak atau global.
8. **Keamanan** — API key disimpan di `.env`, autentikasi dashboard dengan password hash `scrypt` + session cookie `HttpOnly` `SameSite=Strict`, proteksi Helmet CSP, rate limit API & auto-reply, deduplikasi pesan di SQLite, dan pesan grup diabaikan secara default.

---

## Struktur Project

```text
Juky AI Personal Assistant/
├── public/
│   ├── index.html              # Dashboard web dark-mode responsif
│   ├── css/styles.css          # Desain dark obsidian minimalis
│   └── js/
│       ├── api.js              # Fetch wrapper berautentikasi
│       └── app.js              # State, SSE live updates, interaksi UI
├── scripts/
│   └── check-syntax.js         # Pengecekan sintaks seluruh file JS
├── src/
│   ├── index.js                # Entry point & graceful shutdown
│   ├── config/
│   │   └── env.js              # Load/validasi .env & atomic updater
│   ├── database/
│   │   ├── db.js               # Koneksi SQLite (node:sqlite) & skema tabel
│   │   └── repositories.js     # Akses data terstruktur (kontak, pesan, dll.)
│   ├── services/
│   │   ├── exclusionManager.js # Whitelist wajib (PN + LID + alt JID)
│   │   ├── takeoverManager.js  # Logika Takeover Mode & durasi
│   │   ├── rateLimiter.js      # Sliding-window anti-spam & cooldown
│   │   ├── aiEngine.js         # OpenAI Responses API + Structured Outputs
│   │   ├── notificationService.js # Deteksi & notifikasi urgent jujur
│   │   ├── commandHandler.js   # Command !ai, !takeover, !resume, !reset
│   │   └── autoReplyHandler.js # Pipeline pemrosesan pesan lengkap
│   ├── whatsapp/
│   │   └── connection.js       # Socket Baileys v7, QR, reconnect, LID sync
│   ├── dashboard/
│   │   ├── server.js           # Express 5 + Helmet + rate limit + error handler
│   │   ├── middleware/auth.js  # Validasi session cookie & Origin check
│   │   └── routes/
│   │       ├── auth.js         # Login, logout, session check
│   │       └── api.js          # Endpoint REST & SSE /api/events
│   └── utils/
│       ├── phone.js            # Normalisasi & validasi nomor/JID/LID
│       ├── crypto.js           # scrypt hash, timingSafeEqual, maskSecret
│       └── logger.js           # Pino logger + sink SQLite + EventEmitter
├── tests/
│   └── core.test.js            # Automated test suite (node:test)
├── .env.example                # Template variabel lingkungan
├── .gitignore                  # Mengecualikan .env, session WA, DB, log
├── package.json
└── README.md
```

---

## Persyaratan

- **Node.js >= 22.5.0** (direkomendasikan Node.js 24 LTS agar `node:sqlite` berjalan optimal tanpa compiler C++).
- Akun WhatsApp aktif di HP.
- **API Key AI Gratis** (pilih salah satu):
  - **Google Gemini (Direkomendasikan, gratis):** [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
  - **Groq Cloud (Gratis & cepat):** [console.groq.com/keys](https://console.groq.com/keys)
  - **OpenRouter (Model `:free`):** [openrouter.ai/keys](https://openrouter.ai/keys)
  - **Ollama Lokal (100% gratis offline):** [ollama.com/download](https://ollama.com/download)
  - Atau **OpenAI Platform (Berbayar):** [platform.openai.com/api-keys](https://platform.openai.com/api-keys)

---

## Panduan Instalasi & Menjalankan di Windows (VS Code)

1. **Buka folder project** di VS Code (`D:\Coding\Juky AI Personal Assistant`).
2. **Buka Terminal** di VS Code (`Ctrl + ~`).
   > **Catatan PowerShell Windows:** Jika `npm` diblokir oleh *Execution Policy* (`npm.ps1 cannot be loaded`), gunakan **`npm.cmd`** atau buka terminal **Command Prompt (cmd)**.
3. **Install dependencies** (jika belum terpasang):
   ```powershell
   npm.cmd install
   ```
4. **Buat file `.env` dari `.env.example`:**
   ```powershell
   Copy-Item .env.example .env
   ```
5. **Edit file `.env`**, lalu isi minimal:
   - `DASHBOARD_USERNAME` (contoh: `admin`)
   - `DASHBOARD_PASSWORD` (**wajib diganti** dengan password kuat)
   - `AI_PROVIDER` (`gemini`, `groq`, `openrouter`, `ollama`, atau `openai`) dan API key sesuai provider (bisa juga langsung diatur & diganti kapan saja dari menu **OpenAI & Sistem** di dashboard!)
   - `OWNER_NUMBER` (opsional, contoh: `6281234567890` — jika kosong, notifikasi penting dikirim ke *self-chat* akun WhatsApp yang terhubung)
6. **Jalankan bot & dashboard:**
   ```powershell
   npm.cmd start
   ```
   Untuk mode development dengan auto-reload saat file diedit:
   ```powershell
   npm.cmd run dev
   ```
7. **Buka dashboard web** di browser:
   ```text
   http://127.0.0.1:3000
   ```
8. **Login** memakai username & password di `.env`, lalu **scan QR Code** dari menu **Ringkasan** (atau dari terminal):
   - Buka WhatsApp di HP → **Perangkat Tertaut** → **Tautkan Perangkat** → scan QR.

---

## Cara Menggunakan Nomor Pengecualian (Whitelist)

1. Buka menu **Pengecualian** di dashboard.
2. Masukkan nomor WhatsApp (misal `081234567890`, `+6281234567890`, atau format `123456@lid`), nama kontak, dan kategori (`Dosen`, `Keluarga`, `Atasan`, dll.).
3. Klik **Simpan ke Whitelist**.
4. Gunakan kotak **Cek** di bawah form untuk memverifikasi status nomor kapan saja.
5. Pesan dari nomor yang aktif di whitelist langsung dicatat sebagai dilewati dan **tidak pernah dikirim ke OpenAI API**.

> **Catatan tentang `@lid`:** WhatsApp modern kadang mengirim pesan menggunakan Linked Identity (`@lid`). Bot otomatis menyimpan pemetaan `LID ↔ Nomor Telepon` dari event Baileys (`lid-mapping.update`, `remoteJidAlt`, dan daftar kontak) ke SQLite agar whitelist berbasis nomor tetap efektif.

---

## Command WhatsApp (Khusus Pemilik Akun)

Kirim perintah ini dari WhatsApp Anda sendiri (paling aman di chat **Message Yourself / Kirim ke Diri Sendiri**). Jika diketik di chat kontak lain, konfirmasi bot otomatis dikirim ke self-chat Anda agar tidak terlihat oleh lawan bicara.

| Command | Fungsi |
| --- | --- |
| `!ai on` | Mengaktifkan auto-reply AI secara global |
| `!ai off` | Mematikan auto-reply AI secara global |
| `!ai status` | Melihat status WA, AI, statistik hari ini, takeover, & whitelist |
| `!takeover [nomor]` | Mengaktifkan Takeover Mode untuk kontak (opsional: durasi menit) |
| `!resume [nomor]` | Mengaktifkan AI kembali untuk kontak yang sedang di-takeover |
| `!reset [nomor]` | Menghapus riwayat memory percakapan kontak tersebut |
| `!help` | Menampilkan daftar command |

> **Keamanan:** Kontak lain yang mengirim `!ai off` atau perintah lainnya **tidak akan** bisa mengendalikan bot Anda.

---

## Verifikasi & Testing

Jalankan pengecekan sintaks dan seluruh unit/integration test:

```powershell
npm.cmd run check
npm.cmd test
```

---

## Keamanan Penting

- **Jangan pernah** mengunggah file `.env`, folder `data/wa_session/`, atau file database `data/*.db` ke GitHub (semuanya sudah otomatis diblokir oleh `.gitignore`).
- Jangan menjalankan dashboard ke internet publik (`HOST=0.0.0.0`) tanpa reverse proxy HTTPS (`COOKIE_SECURE=true`) dan password kuat.
- Baileys adalah library tidak resmi WhatsApp Web. Gunakan secara bijak, jangan melakukan spam massal, dan pertahankan rate limit agar risiko pembatasan akun minimal.
- `OPENAI_API_KEY` tidak pernah dikirim kembali ke browser; dashboard hanya menampilkan versi ter-masking (misalnya `sk-••••••••1234`).

---

## Troubleshooting

- **Error `npm.ps1 cannot be loaded` di PowerShell:** Gunakan `npm.cmd start` atau ganti terminal VS Code ke Command Prompt.
- **QR Code tidak muncul:** Periksa koneksi internet, buka menu **Ringkasan**, lalu klik **Reconnect** atau **Reset Sesi**.
- **Bot tidak membalas pesan:**
  1. Pastikan status WhatsApp **Terhubung** dan toggle **AI Auto-Reply** menyala.
  2. Pastikan `OPENAI_API_KEY` sudah diisi dan lulus tombol **Tes Koneksi** di menu **OpenAI & Sistem**.
  3. Periksa apakah kontak ada di **Whitelist** atau sedang dalam **Takeover Mode**.
  4. Cek menu **Log Aktivitas** untuk melihat alasan pesan dilewati atau error API.
- **Warning `ExperimentalWarning: SQLite is an experimental feature`:** Pesan bawaan Node.js untuk modul `node:sqlite`. Aman diabaikan pada Node.js 22.5+/24.x.
