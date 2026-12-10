#!/usr/bin/env node
// language: JavaScript, file: saweria-login-capture.js, runtime: Node 18+ (Termux), zero deps
// Saves a Saweria login: either turns a Cloudflare Turnstile token into a session
// (email+password from env or prompt), or stores a Bearer token copied from the browser.
// The password is never written to disk. Only the token is saved, in saweria-session.json (chmod 600).
//
// Usage:
//   node saweria-login-capture.js                         # login with email/password + Turnstile token
//   node saweria-login-capture.js --token "<bearer>"      # store a token copied from the browser
//   node saweria-login-capture.js --from-browser          # same, but read token from clipboard-less stdin
//   node saweria-login-capture.js --show                  # print the saved token
//
// Env: SAWERIA_EMAIL, SAWERIA_PASSWORD (optional; prompted if missing)
// Get the Turnstile token in a browser on https://saweria.co/login after the captcha turns green:
//   document.querySelector('[name="cf-turnstile-response"]').value

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const API = 'https://backend.saweria.co';
const SESSION_FILE = path.join(__dirname, 'saweria-session.json');
const UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

function saveSession(token, account) {
  const record = {
    token,
    account: account || null,
    saved_at: new Date().toISOString(),
    source: 'saweria-login-capture.js',
  };
  fs.writeFileSync(SESSION_FILE, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(SESSION_FILE, 0o600);
  return record;
}

function loadSession() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (hidden) {
      const onData = (char) => {
        if (['\n', '\r', '\u0004'].includes(char.toString())) {
          process.stdin.removeListener('data', onData);
          process.stdout.write('\n');
        } else {
          process.stdout.write('*');
        }
      };
      process.stdin.on('data', onData);
      process.stdout.write(question);
      rl.question('', (answer) => {
        rl.close();
        resolve(answer);
      });
    } else {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
    }
  });
}

async function loginWithPassword(email, password, captchaToken) {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://saweria.co',
      Referer: 'https://saweria.co/',
      'User-Agent': UA,
    },
    body: JSON.stringify({ email, password, captcha_token: captchaToken }),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, token: res.headers.get('authorization') };
}

async function checkToken(token) {
  const res = await fetch(`${API}/donations/balance`, {
    headers: { Authorization: token, 'User-Agent': UA },
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

(async () => {
  if (has('--show')) {
    const s = loadSession();
    if (!s) {
      console.error(`no session saved at ${SESSION_FILE}`);
      process.exit(1);
    }
    console.log(JSON.stringify(s, null, 2));
    return;
  }

  const directToken = valueOf('--token');
  if (directToken || has('--from-browser')) {
    let token = directToken;
    if (!token) {
      console.log('paste the Authorization value copied from the browser (saweria.co):');
      token = (await ask('token> ')).trim();
    }
    if (!token) {
      console.error('empty token');
      process.exit(1);
    }
    const check = await checkToken(token);
    const record = saveSession(token, check.status === 200 ? check.json?.data ?? null : null);
    console.log(
      `saved to ${SESSION_FILE} (chmod 600). backend check: HTTP ${check.status}${check.status === 200 ? ' — token valid' : ' — token rejected or expired'}`
    );
    if (check.status !== 200) console.log(JSON.stringify(record, null, 2));
    return;
  }

  const email = process.env.SAWERIA_EMAIL || (await ask('saweria email: ')).trim();
  const password =
    process.env.SAWERIA_PASSWORD || (await ask('saweria password (hidden): ', { hidden: true }));
  const captchaToken = (await ask('turnstile token (cf-turnstile-response): ')).trim();

  const result = await loginWithPassword(email, password, captchaToken);
  if (result.status === 200 && result.token) {
    const record = saveSession(result.token, result.json?.data ?? null);
    console.log(`login ok. saved to ${SESSION_FILE} (chmod 600)`);
    console.log(JSON.stringify({ account: record.account }, null, 2));
  } else {
    console.error(`login failed: HTTP ${result.status} ${result.json?.message || ''}`);
    if (result.json?.message === 'CAPTCHA_INVALID')
      console.error('the Turnstile token is invalid or expired (tokens last ~5 min, single use)');
    process.exit(2);
  }
})().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
