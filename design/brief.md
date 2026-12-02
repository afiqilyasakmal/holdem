# One-Page Brief — "Holdem Kamar" (Texas Hold'em Multiplayer Browser)

> Output dari langkah `/brainstorm` (rigor: minimal) ala Claude Code Game Studios.

## Pitch
Texas Hold'em No-Limit untuk main bareng teman via browser. Satu orang bikin meja,
dapat **kode 4 karakter** (mis. `K7QX`), yang lain join pakai kode itu. Jalan di HP dan laptop.

## Pilar
1. **Masuk dalam 10 detik** — isi nama, bikin/join meja, tanpa akun.
2. **Adil & aman** — server-authoritative: kartu dikocok dan dinilai di server; kartu lawan tidak pernah dikirim ke browser sebelum showdown.
3. **Nyaman di layar kecil** — tombol aksi besar di bawah, kursi sendiri selalu di bawah meja.

## Aturan inti
| Hal | Nilai (data-driven, lihat `src/gameplay/config.js`) |
|---|---|
| Pemain | min 2, maks 6 |
| Varian | No-Limit Texas Hold'em |
| Chip awal | 1.000 (bisa diatur host: 500 / 1.000 / 2.000 / 5.000) |
| Blind | 10/20 (bisa diatur host) |
| Waktu giliran | 30 detik → otomatis check/fold, pemain ditandai "away" |
| Jeda setelah showdown | 6 detik, lalu hand berikutnya otomatis |
| Join saat permainan berjalan | boleh, ikut mulai hand berikutnya |
| Chip habis | tombol "Rebuy" (chip awal lagi), ikut hand berikutnya |

Aturan detail: heads-up (dealer = small blind, aksi pertama preflop), min-raise = ukuran raise terakhir,
all-in short raise tidak membuka ulang aksi, side pot, split pot (chip ganjil ke pemenang terdekat kiri dealer).

## Lingkup MVP
- Masuk: buat meja / join pakai kode / link undangan `?room=KODE`
- Lobby: daftar pemain, host menekan **Mulai** (aktif jika ≥ 2 pemain)
- Meja: kartu, pot, giliran + timer, aksi Fold/Check/Call/Raise (slider + ½ pot, pot, all-in)
- Showdown: kartu dibuka, nama kombinasi, pemenang disorot
- Reconnect otomatis setelah refresh (token di localStorage)

## Di luar lingkup (nanti)
Chat, avatar, kenaikan blind berkala, turnamen, suara, statistik.

## Edge case yang harus ditangani
Pemain keluar saat gilirannya · semua all-in sebelum river · hanya 1 pemain bertahan · pemain join saat hand berjalan ·
pemain bangkrut · host keluar (host pindah ke pemain lain) · dua request aksi bersamaan (lock).
