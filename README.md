# 🔍 Saweria.co Teardown — API Map & Payment Gateway Notes

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-Frontend-black.svg?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933.svg?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Dependencies-Zero%20(Pure%20Native)-blue.svg?style=for-the-badge" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Platform-Termux%20%7C%20Linux-brightgreen.svg?style=for-the-badge" alt="Termux | Linux" />
  <img src="https://img.shields.io/badge/Type-Reverse%20Engineering-purple.svg?style=for-the-badge" alt="Reverse Engineering" />
</p>

Dokumentasi hasil pembongkaran **saweria.co** (frontend Next.js) dan API **backend.saweria.co**, lengkap dengan bundle JavaScript asli, halaman yang di-scrape, dan tooling client (payment intent QRIS, verifikasi webhook, capture sesi).

- **Tanggal:** 10 Desember 2026
- **Build frontend:** `dChcM7LByRV4ER8-ZQtkP`
- **Akun uji:** `ConvertSW` (tier BASIC)
- **Metode:** analisis statis bundle, fetch endpoint publik, uji endpoint terautentikasi dengan token sesi sendiri, unit test signature webhook. Tanpa observasi browser/runtime otomatis.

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

## 🏗️ Arsitektur

- **Frontend** `saweria.co`: Next.js + Chakra UI, i18n `id`/`ja`/`en`, 150+ route (`/transactions`, `/transactions/cashout`, `/toko`, `/wishlist`, `/overlays/*`, `/widgets/*`, `/docs/webhook`, `/admin/integrations`, …).
- **API** `backend.saweria.co`: Bearer token di header `Authorization`; sesi web disimpan di localStorage dan dilampirkan fetch wrapper di bundle.
- **Pembayaran:** Midtrans Snap di sisi Saweria (route web `/qris/snap/<id>`, `/va/snap/<id>`, `/receipt/snap/<id>`). QRIS yang dikembalikan API berisi payload Xendit (`qr_string`).
- **Captcha login:** Cloudflare Turnstile (`#turnstile-widget`, sitekey `0x4AAAAAABdD0SArXy9tgW81`, field `cf-turnstile-response`). Tanpa token, `POST auth/login` → `CAPTCHA_INVALID`.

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

> 📝 `customer_info` **ditimpa identitas akun pemilik token** (respons mencatat `donator.first_name` = username akun). Identitas donatur tidak ditentukan payload pada request ber-autentikasi.

**Routing hasil:** `qris` → `/qris/snap/<id>`, `wechat_pay` → `/wechat/<payment_id>`, `ovo` → `/open-ovo`, VA → `/va/snap/<id>`, e-wallet lain → `redirect_url`.

### Webhook (jalur integrasi resmi)

Saweria `POST` JSON ke URL milikmu dengan header `Saweria-Callback-Signature`:

```json
{ "version": "string", "created_at": "string", "id": "string",
  "amount_raw": 10000, "cut": -500, "donator_name": "string",
  "donator_email": "string", "donator_is_user": true, "message": "string" }
```

Verifikasi signature (HMAC-SHA256, key = *streaming key* dari dashboard → Integrations → Webhooks):

```python
msg = "".join([version, id, amount_raw, donator_name, donator_email]).encode()
signature = hmac.new(key=streaming_key.encode(), msg=msg, digestmod=sha256).hexdigest()
```

Urutan field **order sensitive** terhadap body callback. Implementasi Node ada di `scripts/saweria_gateway.js` (`verifyWebhookSignature`, subcommand `serve`).

---

## ⚠️ Temuan Operasional

- **Potongan Saweria:** 5% untuk QRIS/VA (bayar 1.000 → saldo +950, `cut: -50`); e-wallet seperti DANA tercatat `cut: 0`.
- **Status pembayaran:** tidak ada endpoint status per-intent (GET `donations/<id>` → 405, hanya `OPTIONS, POST`). Deteksi bayar = polling `GET transactions` + cocokkan order ID di `message` dan nominal, atau lewat webhook.
- **Cloudflare:** request beruntun sesekali dibalas 403 halaman challenge (transient, pulih beberapa detik) → client perlu retry backoff.
- **Sesi:** JWT berlaku ±72 jam; file sesi harus diperlakukan seperti password.

---

## 🤖 Integrasi Bot WhatsApp (~/botwa)

Gateway lama (Pakasir, mati) diganti Saweria:

- `lib/saweria.js` (baru): `createQris`, `findPaid`, `findPaidById`, `listTransactions`, `resolveAccountId`.
- `config.js`: blok `pakasir` → `saweria` (username, sessionFile, harga, minimal deposit).
- `plugins/order.js`, `plugins/reseller.js`, `plugins/buypoin.js`: pembuatan QRIS + polling diganti; log Telegram diperbarui.
- Token dibaca dari env `SAWERIA_TOKEN` atau `~/saweria-re/saweria-session.json` (tidak disimpan di project).

---

## 🔒 Keamanan

File berikut **sengaja tidak disertakan**: sesi/token (`saweria-session.json`), cookie, header login, respons login, dan data transaksi mentah. Semua artefak di paket ini berasal dari halaman publik atau bundle publik.

---

## 🚧 Batasan

- Analisis statis bundle minified; simbol termanggle sehingga beberapa detail (mis. nama key localStorage) tidak dapat dipastikan statis.
- Tidak ada observasi runtime browser; perilaku widget/overlay tidak diverifikasi.
- Endpoint diverifikasi per 10 Desember 2026; Saweria dapat berubah kapan saja.
