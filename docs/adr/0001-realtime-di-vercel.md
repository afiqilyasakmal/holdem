# ADR 0001 — Multiplayer realtime di Vercel

## Status
Diterima

## Konteks
Vercel menjalankan backend sebagai **serverless function**: tidak ada proses yang hidup terus,
tidak ada WebSocket server, dan tiap request bisa mendarat di instance berbeda (memori tidak dibagi).
Poker adalah game **berbasis giliran**, jadi latensi ~1 detik masih terasa wajar.

## Keputusan
1. **State meja disimpan di Redis (Upstash via Vercel Marketplace)** sebagai satu JSON per meja, TTL 6 jam.
   Akses lewat REST API Upstash dengan `fetch` biasa → **nol dependency npm**.
2. **Klien polling** `GET /api/game` tiap ~1,2 detik (lebih jarang saat tab tidak aktif).
   Server mengirim `{same:true}` jika versi state belum berubah supaya hemat bandwidth.
3. **Server-authoritative**: semua logika ada di `src/gameplay/engine.js`; API hanya memvalidasi token
   dan meneruskan aksi. View per pemain (`src/networking/view.js`) menyembunyikan kartu lawan & deck.
4. **Timer tanpa proses latar**: deadline giliran & jeda showdown disimpan di state; dicek secara *lazy*
   setiap ada request (poll dari pemain mana pun memajukan game).
5. **Konkurensi**: mutex per meja dengan `SET lock NX PX 4000` + release via Lua compare-and-delete.
6. **Protokol berversi** (`PROTOCOL_VERSION`) supaya klien lama yang masih terbuka bisa diminta reload.
7. Tanpa env Redis → **fallback memori** (hanya untuk dev lokal; API mengembalikan `store:"memory"` dan UI menampilkan peringatan).

## Konsekuensi
- (+) Deploy cukup `vercel` + sambungkan Upstash; tidak perlu server sendiri.
- (−) Polling memakan kuota command Redis: ±1 command/poll. 6 pemain × 1 poll/1,2 dtk ≈ 18 rb command/jam.
  Kuota gratis Upstash cukup untuk main santai beberapa sesi/bulan; untuk pemakaian berat naikkan plan
  atau ganti transport ke Pusher/Ably/PartyKit (cukup ganti `public/app.js` polling + `store.js`).
