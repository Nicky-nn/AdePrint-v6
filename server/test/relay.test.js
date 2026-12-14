import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/index.js';

test('AdePrint server: encrypted Superadmin onboarding/login + multi-agent routing + FIFO queue', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adeprint-srv-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, printTimeoutMs: 4000 });
  const addr = await app.listen();
  const wsBase = addr.replace(/^http/, 'ws');

  try {
    // 1. Before setup: configured=false, /api/live blocked
    const st0 = await (await fetch(`${addr}/api/auth/status`)).json();
    assert.equal(st0.configured, false);
    assert.equal(st0.authenticated, false);
    assert.equal((await fetch(`${addr}/api/live`)).status, 401);

    // 2. First-time Superadmin setup (encrypted on disk)
    const setupRes = await fetch(`${addr}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dueno@adeprint.com', password: 'super-secret-password' }),
    });
    assert.equal(setupRes.status, 201);
    const cookie = setupRes.headers.get('set-cookie').split(';')[0];

    // Verify owner.enc exists and does NOT contain plaintext password or email
    const encRaw = fs.readFileSync(path.join(tmpDir, 'owner.enc'), 'utf8');
    assert.equal(encRaw.includes('super-secret-password'), false);
    assert.equal(encRaw.includes('dueno@adeprint.com'), false);

    // Second setup attempt must be rejected (409)
    const setup2 = await fetch(`${addr}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'otro@evil.com', password: 'password123' }),
    });
    assert.equal(setup2.status, 409);

    // Wrong password -> 401, right password -> 200
    const badLogin = await fetch(`${addr}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dueno@adeprint.com', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${addr}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dueno@adeprint.com', password: 'super-secret-password' }),
    });
    assert.equal(goodLogin.status, 200);

    // 3. Connect TWO independent agents simultaneously
    const gotA = [];
    const gotB = [];
    const connectAgent = async (agentId, bucket) => {
      const ws = new WebSocket(`${wsBase}/ws?agent_id=${agentId}`);
      await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
      });
      ws.send(JSON.stringify({
        type: 'printer_status',
        printers: [{ alias: 'impresora_1', driver_type: 'escpos_usb', status: 'online' }],
      }));
      ws.addEventListener('message', (evt) => {
        const env = JSON.parse(String(evt.data));
        if (env.type === 'print_job') {
          bucket.push(env.job.job_id);
          ws.send(JSON.stringify({
            type: 'print_ack',
            request_id: env.request_id,
            job_id: env.job.job_id,
            status: 'printed',
          }));
        }
      });
      return ws;
    };

    const wsA = await connectAgent('ag_oficina_a', gotA);
    const wsB = await connectAgent('ag_oficina_b', gotB);
    await new Promise((r) => setTimeout(r, 40));

    // Protected /api/live shows both agents
    const live = await (await fetch(`${addr}/api/live`, { headers: { Cookie: cookie } })).json();
    assert.equal(live.agents_online, 2);

    // Omitting agent_id when 2 agents are online must return 400 (never print to random/all!)
    const ambiguous = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: 'Ambiguous' }),
    });
    assert.equal(ambiguous.status, 400);

    // Targeted print to ag_oficina_a goes ONLY to A
    const resA = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_oficina_a', payload: 'Solo para A' }),
    });
    assert.equal(resA.status, 200);
    assert.equal(gotA.length, 1);
    assert.equal(gotB.length, 0);

    // Burst of 15 concurrent jobs to ag_oficina_b queues in FIFO and goes ONLY to B
    const burst = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        fetch(`${addr}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: 'ag_oficina_b', payload: `Burst #${i + 1}` }),
        }).then(async (r) => ({ status: r.status, body: await r.json() }))
      )
    );
    for (const item of burst) {
      assert.equal(item.status, 200);
      assert.equal(item.body.status, 'printed');
    }
    assert.equal(gotB.length, 15);
    assert.equal(gotA.length, 1);

    wsA.close();
    wsB.close();
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
