'use strict';

// Quick OTA probe: prints exactly what the device would receive.
// Usage: node tools/ota-probe.js [host] [device-mac]

const host = process.argv[2] || '127.0.0.1';
const mac = process.argv[3] || 'c5:71:81:19:ac:42';

async function main() {
  const res = await fetch(`http://${host}:8002/xiaozhi/ota/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Device-Id': mac,
      'Client-Id': 'ota-probe',
    },
    body: JSON.stringify({
      application: { version: '6.6.8' },
      board: { type: 'alpha-mini' },
      mac_address: mac,
    }),
  });
  const text = await res.text();
  console.log(`HTTP ${res.status}`);
  try { console.log(JSON.stringify(JSON.parse(text), null, 2)); }
  catch { console.log(text); }
}

main().catch((e) => { console.error(e); process.exit(1); });
