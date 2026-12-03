# ♠ Holdem Yuk! — Texas Hold'em multiplayer di browser

Main No-Limit Texas Hold'em bareng 2–6 teman. Satu orang **Buat Meja** → dapat **kode 4 karakter** (mis. `K7QX`) →
teman **Gabung** pakai kode itu (atau buka link undangan `https://domainmu/?room=K7QX`). Jalan di HP (portrait & landscape) dan laptop.

- Tanpa akun, tanpa install. Refresh / tutup tab → otomatis masuk lagi ke meja.
- Server-authoritative: kocok kartu pakai `crypto`, kartu lawan tidak pernah dikirim ke browser sebelum showdown.
- Aturan lengkap: blind & dealer berputar, aturan heads-up, min-raise, short all-in, side pot, split pot.
- Timer 30 detik/giliran (otomatis check/fold, pemain jadi "away"), hand berikutnya mulai otomatis.
- Host bisa atur chip awal & blind, mengeluarkan pemain; pemain bangkrut bisa **Rebuy**.
- Shortcut laptop: **F** fold · **C** check/call · **R** raise.
- **Efek suara** untuk semua fase (kocok & bagi kartu, check/call/bet/raise/all-in/fold, chip ke pot, flop/turn/river, showdown, menang/kalah, giliranmu, hitung mundur 5 detik terakhir, join/keluar/rebuy). Dibuat langsung di browser (Web Audio), tanpa file audio. Tombol 🔊/🔇 di kanan atas.
  Di HP, browser baru mengizinkan suara setelah layar disentuh — kalau belum, muncul label **🔈 Ketuk untuk nyalakan suara**. Di iPhone (iOS 16.4+) suara tetap bunyi walau tombol samping mode senyap; bisa dimatikan di menu ⋯ (*Bunyi walau mode senyap*) supaya tidak memotong musik/Spotify.
- **Quick chat 💬** untuk nge-bluff: 20 kalimat siap pakai (Gertak, Pura-pura lemah, Ngompor, Reaksi), 12 emoji, dan ketik bebas (maks 40 karakter). Muncul sebagai gelembung di atas kursi selama ~3 detik dan tercatat di Riwayat. Tanpa filter kata kasar (bisa dinyalakan lewat `filterProfanity` di `CHAT`, `src/gameplay/config.js`). Dibatasi 1 pesan / 2 detik. Bisa dibisukan lewat menu ⋯. Shortcut laptop: **T**.
- **Soundboard 🔊** (tab *Suara* di panel chat): bunyi ledekan yang diputar di HP semua pemain, maksimal 6 detik, satu bunyi dalam satu waktu. Ada 6 bunyi bawaan (Wah-wah, Ba-dum-tss, Airhorn, Salah!, Krik-krik, Petok!) dan 6 slot untuk file MP3 sendiri (lihat *Menambah suara sendiri* di bawah).
- **Animasi ✨**: kartu terbang saat dibagi, chip meluncur ke taruhan → pot → pemenang (angka chip menghitung naik), kartu meja di-flip satu per satu (saat all-in: flop → turn → river bergantian, hasil baru terlihat setelah river terbuka), kartu fold meluncur ke tengah, kursi pemenang bersinar + konfeti, banner **BIG POT!** kalau pot ≥ 50% total chip. Matikan lewat menu ⋯ (*Animasi*); otomatis mati jika HP diatur "kurangi gerakan".
- **Akhiri permainan 🏁** (host, menu ⋯): kalau hand sedang jalan, permainan selesai setelah hand itu (perlu ketuk 2×). Semua melihat **klasemen akhir**: untung/rugi bersih (chip akhir − modal, termasuk rebuy & yang sudah keluar), 🥇🥈🥉, dan penghargaan (Pot Terbesar, Raja All-in, Raja Gertak, Raja Rebuy, Kartu Terbaik, Paling Sering Fold). **Bagikan ke grup** menyimpan klasemen sebagai gambar. Host lalu pilih **Main lagi** (chip & statistik di-reset) atau **Tutup meja** (semua kembali ke halaman depan). **📊 Klasemen sementara** bisa dilihat kapan saja di menu.
- **Pindah host 👑**: host bisa menyerahkan peran host ke pemain atau penonton lain (menu ⋯ → *Jadikan host*).
- **Mode penonton 👀**: orang ke-7 dst. (atau yang menekan *Nonton aja*) jadi penonton, maks 10. Penonton bisa chat & soundboard tapi **tidak melihat kartu pemain** sampai showdown.
  - **Minta gantian**: penonton memilih pemain → pemain dapat pop-up *Kasih kursi / Nanti dulu* (20 detik). Tukeran terjadi setelah hand selesai.
  - **Ambil alih**: pemain yang *Away* bisa langsung diambil alih, di tengah hand sekalipun (kartu & gilirannya ikut).
  - Chip bisa dipilih: **Lanjutin chip dia** atau **Mulai dari awal** (chip pemain lama disimpan dan kembali saat dia duduk lagi).
  - **Antrian**: kursi kosong (pemain keluar / bangkrut tanpa rebuy) otomatis diisi antrian pertama.
  - Pemain bisa **Jadi penonton** lewat menu ⋯ (chip disimpan), lalu **Duduk** lagi kapan saja ada kursi.
  Chat tidak butuh database tambahan: disimpan di data meja yang sama (hanya ~40 kejadian terakhir) dan ikut terhapus bersama meja.
- **Nol dependency npm.**

---

## 🚀 Deploy ke Vercel (±5 menit)

### 1. Upload kode
Push folder ini ke repo GitHub baru, lalu di [vercel.com/new](https://vercel.com/new) **Import** repo tersebut.
Framework Preset: **Other** (sudah diatur di `vercel.json`, tidak perlu build command). Klik **Deploy**.

> Atau via CLI: `npm i -g vercel` lalu jalankan `vercel` di folder ini.

### 2. Sambungkan database Redis (wajib untuk multiplayer)
Vercel menjalankan API sebagai serverless function yang tidak berbagi memori, jadi state meja disimpan di Redis.

1. Buka project di dashboard Vercel → tab **Storage** → **Create Database** / **Browse Marketplace** → pilih **Upstash for Redis** (ada paket gratis).
2. Hubungkan database ke project ini (centang environment Production + Preview).
3. Pastikan di **Settings → Environment Variables** muncul `KV_REST_API_URL` dan `KV_REST_API_TOKEN`
   (nama `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` juga didukung).
   Kalau saat connect kamu mengisi *custom prefix*, hapus prefix-nya atau ganti nama variabel jadi salah satu nama di atas.
4. **Redeploy** (Deployments → ⋯ → Redeploy) supaya env var terbaca.

Kalau Redis belum tersambung, game tetap terbuka tapi muncul banner kuning "Mode memori lokal" dan
pemain di perangkat berbeda bisa tidak saling melihat.

### 3. Main!
Buka URL Vercel-mu → isi nama → **Buat Meja** → bagikan kode/link → host tekan **Mulai Permainan** (min. 2 pemain).

---

## 💻 Jalankan lokal

```bash
npm run dev          # http://localhost:3000  (pakai penyimpanan memori, cukup untuk tes di 1 komputer)
npm test             # unit + integration test (engine, protokol, fuzz 3.000 hand)
```

Tes dari HP di jaringan Wi-Fi yang sama: buka `http://IP-laptop:3000`.

Tes browser end-to-end (opsional, butuh Python Playwright + Chrome): `python3 tests/e2e_browser.py`
→ screenshot tersimpan di `production/qa/evidence/`.

---

## 🧱 Struktur (mengikuti konvensi Claude Code Game Studios)

```
design/brief.md                 One-page brief (output /brainstorm, rigor minimal)
docs/adr/0001-…                 Keputusan arsitektur realtime di Vercel
src/gameplay/config.js          Semua angka tuning (blind, timer, maks pemain, dll.) — data-driven
src/gameplay/cards.js           Deck + evaluator 7 kartu
src/gameplay/engine.js          Mesin Hold'em (murni, tanpa I/O, bisa dites)
src/gameplay/seating.js         Penonton, antrian, minta gantian, ambil alih
src/gameplay/stats.js           Statistik per orang, klasemen, penghargaan
src/gameplay/session.js         Akhiri permainan, main lagi, tutup meja, pindah host
src/networking/rooms.js         Protokol request → engine (create/join/state/act/…)
src/networking/view.js          Proyeksi state per pemain (menyembunyikan kartu lawan & deck)
src/networking/chat.js          Validasi & filter kata kasar untuk chat
src/networking/store.js         Upstash REST (fetch) + fallback memori + lock per meja
api/game.js                     Vercel Serverless Function: POST /api/game
public/                         UI (HTML/CSS/JS murni, responsif) — tidak memegang state game
public/fx.js                    Animasi (chip, kartu, konfeti, banner) via Web Animations API
public/sound.js                 Efek suara (Web Audio) + soundboard
tests/                          node:test (engine, API, chat) + E2E Playwright (main & chat) + mock Upstash
tools/dev-server.js             Server lokal yang meniru Vercel
production/qa/evidence/         Screenshot bukti QA
```

### Cara kerja realtime
Klien polling `POST /api/game {op:"state"}` tiap ~1,2 detik (4 detik saat tab tidak aktif); server membalas
`{same:true}` kalau tidak ada perubahan. Timer giliran & jeda antar-hand dicek *lazy* tiap request,
jadi tidak perlu proses latar. Detail & trade-off: `docs/adr/0001-realtime-di-vercel.md`.

**Kuota:** tiap poll ≈ 1 command Redis. 6 pemain ≈ 18 ribu command/jam. Paket gratis Upstash cukup untuk
main santai; cek dashboard Upstash kalau sering main lama, atau perbesar `POLL_MS` di `public/app.js`.

### Menambah suara sendiri (soundboard)
1. Unduh MP3-nya (mis. dari myinstants: buka halaman bunyinya → **Download MP3**).
2. Ganti namanya sesuai tabel, lalu taruh di folder `public/sounds/`:

   | Tombol | Nama file |
   |---|---|
   | 😩 FAAAH | `faah.mp3` |
   | 😱 DUMM | `dum.mp3` |
   | 🤣 HAHAHA | `haha.mp3` |
   | 🤡 Meme | `meme.mp3` |
   | 💥 Vine Boom | `vine-boom.mp3` |
   | 😢 Sad | `spongebob-sad.mp3` |

3. `git add . && git commit -m "Tambah suara" && git push`. Tombol yang file-nya belum ada otomatis disembunyikan.

Mau tombol lain? Tambah entri di `public/sounds/sounds.json` (`id`, `label`, `emoji`, `file`), taruh file-nya, push.
Klip yang lebih dari 6 detik dipotong otomatis (atur `maxSeconds`); `gain` per klip untuk menyamakan volume. Usahakan file kecil (< 200 KB) supaya cepat dimuat di HP.

### Mengubah aturan
Semua nilai ada di `src/gameplay/config.js` (waktu giliran, jeda showdown, opsi chip/blind, maks pemain).
Kalau mengubah format respons API, naikkan `PROTOCOL_VERSION` di config **dan** `PROTOCOL` di `public/app.js`
— klien lama akan otomatis reload.

---

## 🎮 Lanjut dengan Claude Code Game Studios

Project ini sudah memakai layout & alur template [Claude-Code-Game-Studios](https://github.com/Donchitos/Claude-Code-Game-Studios)
(brief → ADR → `src/gameplay` / `src/networking` terpisah → tes → bukti QA). Template itu fokus ke Godot/Unity/Unreal,
jadi aturan khusus web di sini dibuat sendiri. Untuk iterasi berikutnya pakai agen/skill-nya:

1. Salin folder `.claude/`, `CLAUDE.md`, dan `project.yaml` dari repo template ke root project ini.
2. Buka Claude Code di root project → jalankan `/adopt` (untuk project yang sudah ada), lalu misalnya
   `/create-stories` untuk fitur berikutnya (chat, kenaikan blind, suara), `/code-review`, `/security-audit`, `/qa-plan`.

## Ide fitur berikutnya
Chat/emoji cepat · blind naik berkala (mode turnamen) · efek suara · animasi chip ke pot · statistik sesi ·
transport WebSocket (Pusher/Ably/PartyKit) bila ingin di bawah 1 detik.
