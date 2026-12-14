import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from '../src/index.js';

test('AdePrint lightweight Node relay: WS connect, /api/live, /printers, and smart POST /print', async () => {
  const app = createServer({ port: 0, host: '127.0.0.1', printTimeoutMs: 4000 });
  const addr = await app.listen();
  const wsBase = addr.replace(/^http/, 'ws');

  try {
    // 1. UI & Healthz work
    const uiRes = await fetch(`${addr}/`);
    assert.equal(uiRes.status, 200);
    const hz = await (await fetch(`${addr}/healthz`)).json();
    assert.equal(hz.status, 'ok');
    assert.equal(hz.agent_online, false);

    // 2. Connect Agent WebSocket WITHOUT any token
    const ws = new WebSocket(`${wsBase}/ws`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({ type: 'lan_info', lan_ip: '192.168.100.163', lan_port: 7777 }));
    ws.send(JSON.stringify({
      type: 'printer_status',
      printers: [{ alias: 'printer_pos_80c', driver_type: 'escpos_usb', status: 'online' }],
    }));

    ws.addEventListener('message', (evt) => {
      const env = JSON.parse(String(evt.data));
      if (env.type === 'print_job') {
        ws.send(JSON.stringify({
          type: 'print_ack',
          request_id: env.request_id,
          job_id: env.job.job_id,
          status: 'printed',
        }));
      }
    });

    await new Promise((r) => setTimeout(r, 40));

    // 3. Check /api/live & /printers
    const live = await (await fetch(`${addr}/api/live`)).json();
    assert.equal(live.agent_online, true);
    assert.equal(live.lan_ip, '192.168.100.163');
    assert.equal(live.printers.length, 1);

    // 4. Smart POST /print (URL, zero token)
    const printRes = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/factura.pdf' }),
    });
    assert.equal(printRes.status, 200);
    const ack = await printRes.json();
    assert.equal(ack.status, 'printed');

    // 5. Burst test: send 15 concurrent jobs — all must queue & complete without 429 drops
    const burst = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        fetch(`${addr}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payload: `Ticket burst #${i + 1}` }),
        }).then(async (r) => ({ status: r.status, body: await r.json() }))
      )
    );
    for (const item of burst) {
      assert.equal(item.status, 200);
      assert.equal(item.body.status, 'printed');
    }

    ws.close();
  } finally {
    await app.close();
  }
});
