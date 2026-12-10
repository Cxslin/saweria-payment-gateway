#!/usr/bin/env node
// language: JavaScript, file: saweria_gateway.js, runtime: Node 18+ (Termux), zero deps
// Saweria client: profile/balance/transactions (read), donation payment intents (write),
// and HMAC-SHA256 verification of Saweria webhook callbacks.
//
// Auth: Bearer token from saweria-session.json (see saweria-login-capture.js).
// CLI:
//   node saweria_gateway.js profile [username]     # public profile (defaults to own)
//   node saweria_gateway.js balance
//   node saweria_gateway.js transactions [page]
//   node saweria_gateway.js outgoing [page]
//   node saweria_gateway.js calc <username> --amount 10000 --payment qris
//   node saweria_gateway.js donate <username> --amount 10000 --payment qris \
//        --from Nama --email a@b.c --phone 0812... --message "hi" [--wishlist <id>] [--drift]
//   node saweria_gateway.js serve --port 8080 --key <streaming_key> [--out webhooks.jsonl]
//
// donate creates a REAL payment intent on the target's Saweria page (money can move).
// --drift prints the intent JSON instead of creating one? No: --drift is not a flag; use calc for a dry read.
// serve listens for Saweria HTTP webhooks and verifies Saweria-Callback-Signature.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const API = 'https://backend.saweria.co';
const SESSION_FILE = path.join(__dirname, 'saweria-session.json');
const UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

// Payment types that are routed through the Midtrans Snap flow on the web app.
const SNAP_METHODS = ['linkaja', 'ovo', 'dana', 'qris', 'bca', 'mandiri', 'bni', 'bri', 'permata', 'bjb', 'bsi', 'cimb'];
const EWALLET_METHODS = ['linkaja', 'dana', 'gopay', 'shopeepay', 'gcash', 'paymaya', 'grabpay', 'alipay', 'inter_cc', 'linepay', 'paypay', 'rakutenpay', 'merpay'];
const VA_METHODS = ['bca', 'bni', 'bri', 'permata', 'mandiri', 'bjb', 'bsi', 'cimb'];

function loadToken() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')).token;
  } catch {
    throw new Error(`no session at ${SESSION_FILE} — run saweria-login-capture.js first`);
  }
}

async function request(method, endpoint, { body, auth = true, timeout = 60000 } = {}) {
  const headers = { 'User-Agent': UA, Origin: 'https://saweria.co', Referer: 'https://saweria.co/' };
  if (auth) headers.Authorization = loadToken();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}/${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`${method} ${endpoint} → HTTP ${res.status}: ${json.message || text.slice(0, 200)}`);
    err.status = res.status;
    err.json = json;
    throw err;
  }
  return { json, headers: res.headers };
}

const api = {
  profile: (username) => request('GET', `users/${username}`, { auth: false }),
  ownProfile: (username) => request('GET', `users/${username}`),
  balance: () => request('GET', 'donations/balance'),
  availableBalance: () => request('GET', 'donations/available-balance'),
  transactions: (page = 1, pageSize = 15) => request('GET', `transactions?page=${page}&page_size=${pageSize}`),
  outgoing: (page = 1, pageSize = 15) => request('GET', `transactions/outgoing?page=${page}&page_size=${pageSize}`),

  calculatePgAmount: (username, payload) =>
    request('POST', `donations/${username}/calculate_pg_amount`, { body: payload }),
  calculateWishlistAmount: (username, payload) =>
    request('POST', `donations/${username}/calculate_wishlist_amount`, { body: payload }),

  // The donation routes are keyed by the streamer's account UUID, not the username:
  // resolve it with GET users/<username> first.
  resolveId: async (username) => {
    const { json } = await api.profile(username);
    return json.data.id;
  },

  // payment_type: qris | ovo | dana | gopay | shopeepay | bca | bni | bri | mandiri | permata | ...
  createDonation: async (username, { amount, payment_type, from, email, phone, message = '', agree = true, notUnderage = true, wishlist_id, media }) => {
    const accountId = await api.resolveId(username);
    const payload = {
      amount: Number(amount),
      message,
      payment_type,
      agree,
      notUnderage,
      customer_info: { first_name: from, email, phone },
    };
    if (wishlist_id) payload.wishlist_id = wishlist_id;
    if (media) payload.media = media;
    const endpoint = SNAP_METHODS.includes(payment_type)
      ? `donations/snap/${accountId}`
      : `donations/${accountId}`;
    return request('POST', endpoint, { body: payload });
  },
};

// Route the returned intent to the page the web app would open.
function donationRoute(paymentType, data) {
  if (paymentType === 'qris') return `/qris/snap/${data.id}`;
  if (paymentType === 'wechat_pay') return `/wechat/${data.payment_id}`;
  if (paymentType === 'ovo') return '/open-ovo';
  if (EWALLET_METHODS.includes(paymentType) && data.redirect_url) return data.redirect_url;
  if (VA_METHODS.includes(paymentType)) return `/va/snap/${data.id}`;
  return null;
}

// The webhook body Saweria POSTs, and its signature contract (docs/webhook):
// header Saweria-Callback-Signature = HMAC-SHA256(streaming_key, version+id+amount_raw+donator_name+donator_email)
function verifyWebhookSignature(headers, body, streamingKey) {
  const got = headers['saweria-callback-signature'];
  if (!got) return false;
  const msg = [body.version, body.id, body.amount_raw, body.donator_name, body.donator_email].join('');
  const expected = crypto.createHmac('sha256', streamingKey).update(msg).digest('hex');
  const a = Buffer.from(String(got));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- CLI ----------
function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    }
  }
  return flags;
}

function money(n) {
  return Number(n).toLocaleString('id-ID');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const positional = rest.filter((x, i) => !x.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--') && !rest[i - 1].includes('=')));

  switch (cmd) {
    case 'profile': {
      const username = positional[0] || JSON.parse(Buffer.from(loadToken().split('.')[1], 'base64url').toString()).username;
      const { json } = await api.profile(username);
      console.log(JSON.stringify(json.data, null, 2));
      break;
    }
    case 'balance': {
      const [{ json: bal }, { json: avail }] = await Promise.all([api.balance(), api.availableBalance()]);
      console.log(`balance: ${money(bal.data.balance)} ${bal.data.currency}`);
      console.log(`available: ${money(avail.data.available_balance)} ${avail.data.currency}`);
      break;
    }
    case 'transactions':
    case 'outgoing': {
      const page = Number(positional[0] || 1);
      const { json } = await (cmd === 'transactions' ? api.transactions(page) : api.outgoing(page));
      const t = json.data.transactions;
      console.log(`page ${json.data.current_page} — ${t.length} entries`);
      for (const x of t) {
        console.log(
          `${x.created_at} | ${money(x.amount)} | cut ${money(x.cut)} | ${x.etc?.bank_code || '-'} | ${x.failure_code || 'SUCCESS'} | ${x.message || ''}`
        );
      }
      break;
    }
    case 'calc': {
      const [username] = positional;
      const { json } = await api.calculatePgAmount(username, {
        amount: Number(flags.amount),
        message: flags.message || '',
        payment_type: flags.payment,
        customer_info: { first_name: flags.from || 'Tes', email: flags.email || 'tes@example.com', phone: flags.phone || '081200000000' },
      });
      console.log(JSON.stringify(json.data, null, 2));
      break;
    }
    case 'donate': {
      const [username] = positional;
      const { json } = await api.createDonation(username, {
        amount: flags.amount,
        payment_type: flags.payment,
        from: flags.from,
        email: flags.email,
        phone: flags.phone,
        message: flags.message || '',
        wishlist_id: flags.wishlist,
      });
      const route = donationRoute(flags.payment, json.data || {});
      console.log(JSON.stringify({ data: json.data, route }, null, 2));
      break;
    }
    case 'serve': {
      const port = Number(flags.port || 8080);
      const key = flags.key;
      const out = flags.out || 'webhooks.jsonl';
      if (!key) throw new Error('--key <streaming_key> is required (dashboard → Integrations → Webhooks)');
      http
        .createServer((req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405).end();
            return;
          }
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let body;
            try {
              body = JSON.parse(raw);
            } catch {
              res.writeHead(400).end('bad json');
              return;
            }
            const ok = verifyWebhookSignature(req.headers, body, key);
            const record = { received_at: new Date().toISOString(), signature_valid: ok, body };
            fs.appendFileSync(out, JSON.stringify(record) + '\n');
            console.log(`${record.received_at} ${ok ? 'OK ' : 'BAD'} ${body.donator_name} ${money(body.amount_raw)} "${body.message}"`);
            res.writeHead(ok ? 200 : 401).end(ok ? 'ok' : 'bad signature');
          });
        })
        .listen(port, () => console.log(`listening on :${port}, events → ${out}`));
      break;
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 23).join('\n'));
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { api, verifyWebhookSignature, donationRoute, SNAP_METHODS };
