const BASE = process.env.BASE || 'http://127.0.0.1:8801';

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
});
const data = await login.json();
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const r = await fetch(`${BASE}/api/runtime/switch-companion`, {
  method: 'POST',
  headers: { cookie, 'x-csrf-token': data.csrf, 'content-type': 'application/json' },
  body: '{}',
});
console.log(r.status, await r.text());
if (!r.ok) process.exitCode = 1;
