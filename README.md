# 💳 Saweria Payment Gateway & API Teardown

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-Frontend-black.svg?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933.svg?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Dependencies-Zero%20(Pure%20Native)-blue.svg?style=for-the-badge" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Platform-Termux%20%7C%20Linux-brightgreen.svg?style=for-the-badge" alt="Termux | Linux" />
  <img src="https://img.shields.io/badge/Type-Reverse%20Engineering-purple.svg?style=for-the-badge" alt="Reverse Engineering" />
</p>

Toolkit pembayaran **Saweria** sekaligus dokumentasi API `backend.saweria.co` hasil pembongkaran bundle Next.js `saweria.co`. Berisi client payment intent QRIS, verifikasi webhook HMAC, capture sesi, dan peta endpoint lengkap.

Build frontend yang dianalisis: `dChcM7LByRV4ER8-ZQtkP`. Metode: analisis statis bundle, fetch endpoint publik, uji endpoint terautentikasi dengan sesi sendiri, unit test signature webhook.

---

## 📦 Isi Paket

```
public/     halaman hasil scrape (home, login, transactions, snap, docs/webhook)
            + _buildManifest.js dan _ssgManifest.js
chunks/     52 bundle JavaScript dari 5 halaman (sumber endpoint & logika)
scripts/    saweria_gateway.js               client API + webhook server
            saweria-login-capture.js        simpan sesi Bearer token (chmod 600)
            saweria-token-bookmarklet.txt   bookmarklet ambil token dari browser
```

---

## 🚀 Instalasi

Prasyarat: **Node.js 18+** (fetch/AbortSignal bawaan), akun Saweria, dan Termux atau Linux.

```bash
git clone https://github.com/Cxslin/saweria-payment-gateway.git
cd saweria-payment-gateway
node --version   # pastikan v18 atau lebih baru
```

Tidak ada dependency eksternal, jadi **tidak perlu** `npm install`.

---

## 📖 Penggunaan

### 1. Ambil sesi (token Bearer)

Login Saweria dijaga Cloudflare Turnstile, jadi token diambil sekali dari browser:

```bash
# Opsi A: login langsung (email + password + token Turnstile)
node scripts/saweria-login-capture.js

# Opsi B: tempel token Bearer yang sudah ada
node scripts/saweria-login-capture.js --token "<bearer-token>"

# Opsi C: tempel lewat stdin
node scripts/saweria-login-capture.js --from-browser

# Cek sesi tersimpan
node scripts/saweria-login-capture.js --show
```

Token Turnstile didapat dari browser di `https://saweria.co/login` setelah captcha hijau:

```js
document.querySelector('[name="cf-turnstile-response"]').value
```

Bookmarklet `scripts/saweria-token-bookmarklet.txt` bisa mengambil token langsung dari localStorage saat kamu sudah login di browser (di address bar mobile, ketik `java` dulu sebelum paste).

Sesi disimpan di `saweria-session.json` (chmod 600) dan divalidasi lewat `GET donations/balance`.

### 2. Client gateway

```bash
# Profil publik (default: username dari token)
node scripts/saweria_gateway.js profile [username]

# Saldo akun
node scripts/saweria_gateway.js balance

# Riwayat transaksi masuk / keluar
node scripts/saweria_gateway.js transactions [page]
node scripts/saweria_gateway.js outgoing [page]

# Hitung total + fee sebelum bayar
node scripts/saweria_gateway.js calc <username> --amount 10000 --payment qris

# Buat intent pembayaran QRIS (menghasilkan qr_string + route)
node scripts/saweria_gateway.js donate <username> --amount 1000 --payment qris \
  --from Nama --email a@b.c --phone 0812... --message "order 123"
```

`donate` membuat intent nyata di halaman Saweria target: `qris` mengembalikan `qr_string` dan route `/qris/snap/<id>`, VA ke `/va/snap/<id>`, e-wallet ke `redirect_url`/`/open-ovo`.

### 3. Webhook server

```bash
node scripts/saweria_gateway.js serve --port 8080 --key <streaming_key> --out webhooks.jsonl
```

Server menerima callback Saweria, memverifikasi `Saweria-Callback-Signature` (HMAC-SHA256), lalu mencatat event ke `webhooks.jsonl`. Streaming key ada di dashboard Saweria → Integrations → Webhooks; URL publik server ini didaftarkan di sana.

Header signature = `HMAC-SHA256(streaming_key, version + id + amount_raw + donator_name + donator_email)`, urutan field sensitif.

---

## 🏗️ Arsitektur

- **Frontend** `saweria.co`: Next.js + Chakra UI, i18n `id`/`ja`/`en`, 150+ route (`/transactions`, `/transactions/cashout`, `/toko`, `/wishlist`, `/overlays/*`, `/widgets/*`, `/docs/webhook`, `/admin/integrations`, …).
- **API** `backend.saweria.co`: Bearer token di header `Authorization`; sesi web disimpan di localStorage dan dilampirkan fetch wrapper di bundle.
- **Pembayaran:** Midtrans Snap di sisi Saweria (`/qris/snap/<id>`, `/va/snap/<id>`, `/receipt/snap/<id>`); `qr_string` yang dikembalikan berisi payload Xendit.
- **Captcha login:** Cloudflare Turnstile (`#turnstile-widget`, sitekey `0x4AAAAAABdD0SArXy9tgW81`, field `cf-turnstile-response`); tanpa token `POST auth/login` → `CAPTCHA_INVALID`.

---

## 🗺️ Peta Endpoint

### Publik (tanpa login)

| Endpoint | Keterangan |
|---|---|
| `GET users/<username>` | Profil publik streamer; **404 jika username tidak terdaftar** |
| `GET wishlists/public/<username>?page=&limit=&status=` | Wishlist publik |
| `GET store/products/public/<username>` | Produk toko publik |

Profil publik memuat: `challenge, currency, description, has_store, has_wishlist, id, mabar, overlay, platform_fee_applied, plus, profile_picture, socials, tier_key, transaction_fee_policy, username, verified, vote`.

### Autentikasi

| Endpoint | Keterangan |
|---|---|
| `POST auth/login` | Body `{email, password, captcha_token, otp?}`; token di **header respons** `Authorization` |
| `POST auth/register` | `{email, password, username}` |
| `POST auth/logout` | Akhiri sesi |

### Terautentikasi (Bearer token akun sendiri)

| Endpoint | Keterangan |
|---|---|
| `GET donations/balance` | Saldo akun `{balance, currency}` |
| `GET donations/available-balance` | Saldo siap cair |
| `GET transactions?page=1&page_size=15` | Riwayat transaksi masuk |
| `GET transactions/outgoing?page=1&page_size=15` | Penarikan/transaksi keluar |
| `GET transactions/download` | Unduh riwayat |
| `POST transactions/cashout` | Pencairan saldo |

### Donasi / Pembayaran

| Endpoint | Keterangan |
|---|---|
| `POST donations/<UUID akun>` | Buat intent pembayaran (non-Snap) |
| `POST donations/snap/<UUID akun>` | Buat intent pembayaran (Snap: qris, ovo, dana, linkaja, VA bank) |
| `POST donations/<username>/calculate_pg_amount` | Hitung total + fee; body wajib punya `message` |
| `POST donations/<username>/calculate_wishlist_amount` | Hitung amount wishlist |
| `POST donations/replay/<id>` | Replay alert donasi |

> ⚠️ **Path tidak seragam:** pembuatan donasi memakai **UUID akun** (`GET users/<username>` → `data.id`), sedangkan kalkulasi fee memakai **username**. `POST donations/<username>` → 404.

**Payload pembuatan donasi:**
```json
{
  "amount": 1000,
  "message": "ORDER-... | keterangan",
  "payment_type": "qris",
  "agree": true,
  "notUnderage": true,
  "customer_info": { "first_name": "...", "email": "...", "phone": "..." }
}
```

**Respons (QRIS):**
```json
{ "data": { "id": "<uuid intent>", "status": "PENDING", "amount": 1000,
  "qr_string": "00020101021226650013CO.XENDIT.WWW...",
  "payment_type": "qris", "user_id": "<uuid akun>" } }
```

> 📝 `customer_info` **ditimpa identitas akun pemilik token** pada request ber-autentikasi; identitas donatur tidak ditentukan payload.

---

## ⚠️ Temuan Operasional

- **Potongan Saweria:** 5% untuk QRIS/VA (bayar 1.000 → saldo +950, `cut: -50`); e-wallet seperti DANA tercatat `cut: 0`.
- **Status pembayaran:** tidak ada endpoint status per-intent (GET `donations/<id>` → 405, hanya `OPTIONS, POST`). Deteksi bayar = polling `GET transactions` + cocokkan order ID di `message` dan nominal, atau lewat webhook.
- **Cloudflare:** request beruntun sesekali dibalas 403 halaman challenge (transient, pulih beberapa detik) → client perlu retry backoff.
- **Sesi:** JWT berlaku ±72 jam; file sesi harus diperlakukan seperti password.

---

## 🔒 Keamanan & Batasan

- File rahasia **sengaja tidak disertakan**: sesi/token (`saweria-session.json`), cookie, header login, respons login, dan data transaksi mentah. Semua artefak di paket ini berasal dari halaman publik atau bundle publik.
- Analisis statis bundle minified; simbol termanggle sehingga beberapa detail (mis. nama key localStorage) tidak dapat dipastikan statis.
- Tidak ada observasi runtime browser; perilaku widget/overlay tidak diverifikasi.
- Endpoint diverifikasi per 10 Desember 2026; Saweria dapat berubah kapan saja.
