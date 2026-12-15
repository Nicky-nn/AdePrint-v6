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

    // GET /printers without agent_id must be rejected (400) so it never leaks other customers' agents
    const printersNoAgent = await fetch(`${addr}/printers`);
    assert.equal(printersNoAgent.status, 400);
    const printersA = await (await fetch(`${addr}/printers?agent_id=ag_oficina_a`)).json();
    assert.equal(printersA.agent_id, 'ag_oficina_a');
    assert.equal(printersA.online, true);
    assert.equal(printersA.printers.length, 1);

    // Omitting station_id or device_id must be rejected with 403 (anti-scripting enforcement)
    const noStation = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_oficina_a', payload: 'Sin station' }),
    });
    assert.equal(noStation.status, 403);

    // Omitting agent_id when 2 agents are online must return 400 (never print to random/all!)
    const ambiguous = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station_id: 'st_1', device_id: 'dev_1', payload: 'Ambiguous' }),
    });
    assert.equal(ambiguous.status, 400);

    // Targeted print to ag_oficina_a goes ONLY to A
    const resA = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_oficina_a', station_id: 'st_a', device_id: 'dev_a', payload: 'Solo para A' }),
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
          body: JSON.stringify({ agent_id: 'ag_oficina_b', station_id: 'st_b', device_id: 'dev_b', payload: `Burst #${i + 1}` }),
        }).then(async (r) => ({ status: r.status, body: await r.json() }))
      )
    );
    for (const item of burst) {
      assert.equal(item.status, 200);
      assert.equal(item.body.status, 'printed');
    }
    assert.equal(gotB.length, 15);
    assert.equal(gotA.length, 1);

    // 4. Superadmin creates a User with signed token (max_devices=2, max_printers=3)
    const uRes = await fetch(`${addr}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Cliente Norte',
        email: 'norte@cliente.com',
        password: 'clave-user-123',
        max_devices: 2,
        max_printers: 3,
      }),
    });
    assert.equal(uRes.status, 201);
    const createdUser = await uRes.json();
    assert.ok(createdUser.token.startsWith('adp.'));

    // Verify users.enc is encrypted (no plaintext password)
    const usersEnc = fs.readFileSync(path.join(tmpDir, 'users.enc'), 'utf8');
    assert.equal(usersEnc.includes('clave-user-123'), false);

    // Agent connecting with valid user token receives welcome frame with limits
    const wsTok = new WebSocket(`${wsBase}/ws?agent_id=ag_cliente_1&token=${encodeURIComponent(createdUser.token)}`);
    const welcome = await new Promise((res, rej) => {
      wsTok.addEventListener('message', (evt) => res(JSON.parse(String(evt.data))), { once: true });
      wsTok.addEventListener('error', rej, { once: true });
    });
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.user_name, 'Cliente Norte');
    assert.equal(welcome.max_devices, 2);
    assert.equal(welcome.max_printers, 3);

    // Agent connecting with bogus token is rejected (close code 4001)
    const wsBad = new WebSocket(`${wsBase}/ws?agent_id=ag_bad&token=adp.fake.sig`);
    const badCloseCode = await new Promise((res) => {
      wsBad.addEventListener('close', (evt) => res(evt.code), { once: true });
    });
    assert.equal(badCloseCode, 4001);

    // Agent reports a LAN print with client_ip
    wsTok.send(JSON.stringify({
      type: 'job_report',
      report: {
        job_id: 'lan-777',
        printer_alias: 'impresora_1',
        source: 'PC Oficina 2',
        client_ip: '192.168.100.55',
        channel: 'lan',
        status: 'printed',
        printed_at: Math.floor(Date.now() / 1000),
      },
    }));
    await new Promise((r) => setTimeout(r, 40));

    // 5. Client logs in with their own email & password
    const clientLogin = await fetch(`${addr}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'norte@cliente.com', password: 'clave-user-123' }),
    });
    assert.equal(clientLogin.status, 200);
    const clientCookie = clientLogin.headers.get('set-cookie').split(';')[0];
    const clientData = await clientLogin.json();
    assert.equal(clientData.role, 'user');

    // Client CANNOT access Superadmin /api/users (403)
    const forbidUsers = await fetch(`${addr}/api/users`, { headers: { Cookie: clientCookie } });
    assert.equal(forbidUsers.status, 403);

    // Client /api/live sees ONLY their own agent and their own LAN print with IP
    const clientLive = await (await fetch(`${addr}/api/live`, { headers: { Cookie: clientCookie } })).json();
    assert.equal(clientLive.role, 'user');
    assert.equal(clientLive.agents_online, 1);
    assert.equal(clientLive.agents[0].agent_id, 'ag_cliente_1');
    assert.equal(clientLive.recent_jobs.length, 1);
    assert.equal(clientLive.recent_jobs[0].client_ip, '192.168.100.55');
    assert.equal(clientLive.recent_jobs[0].channel, 'lan');
    assert.equal(clientLive.stats.lan, 1);

    // 6. Remote 4G /client page + strict 1-to-1 station binding via /api/remote/ping
    const clientPage = await fetch(`${addr}/client?agent=ag_cliente_1&station=st_cel_1&name=Celular+1`);
    assert.equal(clientPage.status, 200);
    const clientHtml = await clientPage.text();
    assert.ok(clientHtml.includes('Datos Móviles'));

    const boundDevices = new Map();
    wsTok.addEventListener('message', (evt) => {
      const env = JSON.parse(String(evt.data));
      if (env.type === 'station_verify') {
        const cur = boundDevices.get(env.station_id);
        if (!cur || cur === env.device_id) {
          boundDevices.set(env.station_id, env.device_id);
          wsTok.send(JSON.stringify({
            type: 'station_verify_ack',
            request_id: env.request_id,
            ok: true,
            station_name: 'Celular 1',
            device_model: 'iPhone',
          }));
        } else {
          wsTok.send(JSON.stringify({
            type: 'station_verify_ack',
            request_id: env.request_id,
            ok: false,
            error: 'Este enlace ya pertenece a otro equipo (iPhone).',
          }));
        }
      }
    });

    // First phone binds successfully (200)
    const ping1 = await fetch(`${addr}/api/remote/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_cliente_1', station_id: 'st_cel_1', device_id: 'dev-phone-1' }),
    });
    assert.equal(ping1.status, 200);
    const ping1Body = await ping1.json();
    assert.equal(ping1Body.status, 'connected');
    assert.equal(ping1Body.station_name, 'Celular 1');

    // Same phone again stays allowed (200)
    const ping1Again = await fetch(`${addr}/api/remote/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_cliente_1', station_id: 'st_cel_1', device_id: 'dev-phone-1' }),
    });
    assert.equal(ping1Again.status, 200);

    // Second phone trying to reuse the same station link is rejected (403)
    const ping2 = await fetch(`${addr}/api/remote/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'ag_cliente_1', station_id: 'st_cel_1', device_id: 'dev-phone-2' }),
    });
    assert.equal(ping2.status, 403);

    wsTok.close();
    wsA.close();
    wsB.close();
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
