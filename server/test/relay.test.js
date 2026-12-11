import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/index.js';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

test('Relay server: SQLite WAL, Ed25519 license, max_devices, WS print, lan-info & Admin UI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adeprint-node-'));
  const dbPath = path.join(tmpDir, 'relay.db');

  const { fastify, store, signer } = await createApp({
    dbPath,
    adminSecret: 'test-admin-secret',
    printTimeoutMs: 4000,
    logger: false,
  });

  const addr = await fastify.listen({ port: 0, host: '127.0.0.1' });
  const wsBase = addr.replace(/^http/, 'ws');

  try {
    // Verify WAL & busy_timeout=5000
    const { journal_mode } = store.db.prepare('PRAGMA journal_mode').get();
    const { timeout } = store.db.prepare('PRAGMA busy_timeout').get();
    assert.equal(journal_mode, 'wal');
    assert.equal(timeout, 5000);

    // 1. Create branch via Admin API
    const createRes = await fetch(`${addr}/api/admin/branches`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': 'test-admin-secret',
      },
      body: JSON.stringify({
        id: 'branch-1',
        name: 'Restaurante Norte',
        api_key: 'ap_branch_1',
        max_devices: 1,
      }),
    });
    assert.equal(createRes.status, 201);

    // 2. Activate Ed25519 offline license
    const actRes = await fetch(`${addr}/api/license/activate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': 'ap_branch_1',
      },
      body: JSON.stringify({ machine_id: 'mach-xyz' }),
    });
    assert.equal(actRes.status, 200);
    const actData = await actRes.json();
    const parts = actData.license_token.split('.');
    assert.equal(parts.length, 3);
    const pubDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(signer.publicKeyBase64(), 'base64')]);
    const pubKey = crypto.createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
    const sigOk = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), pubKey, Buffer.from(parts[2], 'base64url'));
    assert.equal(sigOk, true);

    // 3. Pair device + enforce max_devices=1
    const pair1 = await fetch(`${addr}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'ap_branch_1' },
      body: JSON.stringify({ name: 'Tablet 1', device_type: 'tablet' }),
    });
    assert.equal(pair1.status, 201);
    const dev1 = await pair1.json();

    const pair2 = await fetch(`${addr}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'ap_branch_1' },
      body: JSON.stringify({ name: 'Tablet 2', device_type: 'tablet' }),
    });
    assert.equal(pair2.status, 409);

    // 4. Connect PC Padre WebSocket
    const ws = new WebSocket(`${wsBase}/ws?api_key=ap_branch_1`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({
      type: 'lan_info',
      lan_ip: '192.168.1.50',
      lan_port: 7777,
    }));
    ws.send(JSON.stringify({
      type: 'printer_status',
      printers: [{ alias: 'cocina', driver_type: 'escpos_tcp', status: 'online', detail: 'ready' }],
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

    await new Promise((r) => setTimeout(r, 50));

    // 5. Verify lan-info endpoint for zero-install browser discovery
    const lanRes = await fetch(`${addr}/api/branch/lan-info`, {
      headers: { 'X-Device-Token': dev1.device_token },
    });
    assert.equal(lanRes.status, 200);
    const lanData = await lanRes.json();
    assert.equal(lanData.lan_ip, '192.168.1.50');
    assert.equal(lanData.lan_url, 'http://192.168.1.50:7777');

    // 6. Send POST /print via Cloud Relay
    const printRes = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Token': dev1.device_token,
      },
      body: JSON.stringify({
        job_id: 'ord-500',
        printer_alias: 'cocina',
        format: 'escpos_text',
        payload: '1x Pizza',
      }),
    });
    assert.equal(printRes.status, 200);
    const ack = await printRes.json();
    assert.equal(ack.status, 'printed');
    assert.equal(ack.job_id, 'ord-500');

    // 7. Verify Admin UI & Overview
    const uiRes = await fetch(`${addr}/`);
    assert.equal(uiRes.status, 200);
    const ovRes = await fetch(`${addr}/api/admin/overview`, {
      headers: { 'X-Admin-Secret': 'test-admin-secret' },
    });
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.equal(ov.summary.online_branches, 1);
    assert.equal(ov.summary.total_devices, 1);
    assert.equal(ov.summary.total_printers, 1);

    ws.close();
  } finally {
    await fastify.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Relay server open-access mode: zero-token WS, GET /printers, and smart POST /print (URL)', async () => {
  const { fastify } = await createApp({
    dbPath: ':memory:',
    openAccess: true,
    printTimeoutMs: 4000,
    logger: false,
  });

  const addr = await fastify.listen({ port: 0, host: '127.0.0.1' });
  const wsBase = addr.replace(/^http/, 'ws');

  try {
    // 1. Connect Agent WebSocket WITHOUT any api_key
    const ws = new WebSocket(`${wsBase}/ws`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({
      type: 'printer_status',
      printers: [{ alias: 'printer_pos_80c', driver_type: 'escpos_usb', status: 'online', detail: 'ok' }],
    }));

    ws.addEventListener('message', (evt) => {
      const env = JSON.parse(String(evt.data));
      if (env.type === 'print_job') {
        assert.equal(env.job.url, 'https://example.com/factura.pdf');
        ws.send(JSON.stringify({
          type: 'print_ack',
          request_id: env.request_id,
          job_id: env.job.job_id,
          status: 'printed',
        }));
      }
    });

    await new Promise((r) => setTimeout(r, 50));

    // 2. GET /printers WITHOUT any token
    const prRes = await fetch(`${addr}/printers`);
    assert.equal(prRes.status, 200);
    const prData = await prRes.json();
    assert.equal(prData.online, true);
    assert.equal(prData.printers.length, 1);

    // 3. POST /print WITHOUT any token or job_id (smart URL)
    const printRes = await fetch(`${addr}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/factura.pdf' }),
    });
    assert.equal(printRes.status, 200);
    const ack = await printRes.json();
    assert.equal(ack.status, 'printed');
    assert.ok(ack.job_id);

    ws.close();
  } finally {
    await fastify.close();
  }
});
