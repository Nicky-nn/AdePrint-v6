import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MaxDevicesReachedError, NotFoundError } from './db.js';
import { BackpressureError, BranchOfflineError, RelayTimeoutError } from './hub.js';
import { DEFAULT_LICENSE_DAYS } from './license.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const STATIC_UI = {
  'index.html': {
    type: 'text/html; charset=utf-8',
    body: fs.readFileSync(path.join(UI_DIR, 'index.html')),
  },
  'styles.css': {
    type: 'text/css; charset=utf-8',
    body: fs.readFileSync(path.join(UI_DIR, 'styles.css')),
  },
  'app.js': {
    type: 'application/javascript; charset=utf-8',
    body: fs.readFileSync(path.join(UI_DIR, 'app.js')),
  },
};

function randomToken(prefix, bytes = 16) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

function bearerToken(authHeader = '') {
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

export function registerRoutes(fastify, { store, hub, signer, config }) {
  // Global CORS + Private Network Access friendly headers
  fastify.addHook('onSend', async (_req, reply, payload) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Device-Token, X-Admin-Secret');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    return payload;
  });

  fastify.options('/*', async (_req, reply) => reply.code(204).send());

  function authenticateBranchApiKey(req) {
    const key = String(req.headers['x-api-key'] || bearerToken(req.headers.authorization) || '').trim();
    if (!key) return null;
    return store.getBranchByApiKey(key);
  }

  function resolveOpenBranch(req) {
    if (!config.openAccess) return null;
    const requested = String(req.query?.branch_id || req.body?.branch_id || 'default').trim() || 'default';
    let b = store.getBranchById(requested);
    if (!b) {
      b = store.upsertBranch({
        id: requested,
        name: requested === 'default' ? 'Default (Acceso Libre)' : requested,
        api_key: `open_${requested}`,
        max_devices: 100,
      });
    }
    return b;
  }

  function authenticateBranchOrDevice(req) {
    const devTok = String(req.headers['x-device-token'] || '').trim();
    if (devTok) {
      const dev = store.getDeviceByToken(devTok);
      if (!dev) return null;
      store.touchDevice(dev.id);
      const branch = store.getBranchById(dev.branch_id);
      return branch ? { branch, source: `cloud_device:${dev.name}` } : null;
    }

    const token = String(req.headers['x-api-key'] || bearerToken(req.headers.authorization) || '').trim();
    if (token) {
      const branch = store.getBranchByApiKey(token);
      if (branch) return { branch, source: 'cloud' };

      const dev = store.getDeviceByToken(token);
      if (dev) {
        store.touchDevice(dev.id);
        const b = store.getBranchById(dev.branch_id);
        return b ? { branch: b, source: `cloud_device:${dev.name}` } : null;
      }
      if (!config.openAccess) return null;
    }

    const openBranch = resolveOpenBranch(req);
    if (openBranch) return { branch: openBranch, source: 'cloud' };
    return null;
  }

  function isAdmin(req) {
    return Boolean(config.adminSecret && req.headers['x-admin-secret'] === config.adminSecret);
  }

  // Embedded Admin Console UI (served directly from memory buffer; zero disk IO per request)
  fastify.get('/', async (_req, reply) => reply.type(STATIC_UI['index.html'].type).send(STATIC_UI['index.html'].body));
  fastify.get('/ui/styles.css', async (_req, reply) => reply.type(STATIC_UI['styles.css'].type).send(STATIC_UI['styles.css'].body));
  fastify.get('/ui/app.js', async (_req, reply) => reply.type(STATIC_UI['app.js'].type).send(STATIC_UI['app.js'].body));

  // Health & Hardware telemetry
  fastify.get('/healthz', async () => {
    const mem = process.memoryUsage();
    return {
      status: 'ok',
      ws_clients: hub.onlineCount(),
      rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heap_used_mb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      uptime_s: Math.floor(process.uptime()),
    };
  });

  // WebSocket tunnel endpoint for AdePrint Agent
  fastify.get('/ws', { websocket: true }, (socket, req) => {
    const apiKey = String(req.headers['x-api-key'] || req.query?.api_key || '').trim();
    let branch = apiKey ? store.getBranchByApiKey(apiKey) : null;
    if (!branch && config.openAccess) {
      branch = resolveOpenBranch(req);
    }
    if (!branch) {
      socket.close(4001, apiKey ? 'invalid api_key' : 'missing api_key');
      return;
    }
    if (branch.license_status === 'suspended') {
      socket.close(4003, 'branch license suspended');
      return;
    }
    hub.registerConnection(branch, socket);
  });

  // List printers currently reported by the connected AdePrint Agent
  fastify.get('/printers', async (req, reply) => {
    const auth = authenticateBranchOrDevice(req);
    if (!auth) return reply.code(401).send({ error: 'invalid credentials' });
    const { branch } = auth;
    return {
      online: hub.isOnline(branch.id),
      lan_ip: branch.lan_ip || '',
      lan_url: branch.lan_ip ? `http://${branch.lan_ip}:${branch.lan_port || 7777}` : '',
      printers: store.listPrintersByBranch(branch.id),
    };
  });

  // Cloud smart print relay endpoint (PDF URL, Image URL, Base64, Text -> Agent via WebSocket)
  fastify.post('/print', async (req, reply) => {
    const auth = authenticateBranchOrDevice(req);
    if (!auth) {
      return reply.code(401).send({ error: 'invalid credentials' });
    }
    const { branch, source } = auth;
    if (branch.license_status === 'suspended') {
      return reply.code(403).send({ error: 'branch license suspended' });
    }

    const job = req.body || {};
    if (!job.payload && !job.url) {
      return reply.code(400).send({ error: 'payload or url is required' });
    }
    const now = Math.floor(Date.now() / 1000);
    if (job.expires_at && Number(job.expires_at) > 0 && now > Number(job.expires_at)) {
      return reply.code(422).send({
        status: 'expired',
        job_id: job.job_id || '',
        error: 'job expired before dispatch',
      });
    }

    const normalizedJob = {
      ...job,
      job_id: job.job_id || randomToken('srvjob', 6),
      printer_alias: job.printer_alias || '',
      branch_id: branch.id,
      source: job.source || source,
    };

    try {
      const ack = await hub.dispatchPrint(branch.id, normalizedJob, config.printTimeoutMs);
      const code = ack.status === 'error' || ack.status === 'expired' ? 422 : 200;
      return reply.code(code).send(ack);
    } catch (err) {
      if (err instanceof BranchOfflineError) {
        return reply.code(503).send({ error: 'agent is offline (not connected to relay /ws)' });
      }
      if (err instanceof BackpressureError) {
        return reply.code(429).send({ error: err.message });
      }
      if (err instanceof RelayTimeoutError) {
        return reply.code(504).send({ error: 'print ack timed out' });
      }
      return reply.code(502).send({ error: err.message });
    }
  });

  // LAN discovery info for zero-install browsers (tries PC Padre IP first, falls back to /print)
  fastify.get('/api/branch/lan-info', async (req, reply) => {
    const auth = authenticateBranchOrDevice(req);
    if (!auth) return reply.code(401).send({ error: 'invalid credentials' });
    const { branch } = auth;
    const port = branch.lan_port || 7777;
    return {
      branch_id: branch.id,
      online: hub.isOnline(branch.id),
      lan_ip: branch.lan_ip || '',
      lan_port: port,
      lan_url: branch.lan_ip ? `http://${branch.lan_ip}:${port}` : '',
    };
  });

  // Offline Ed25519 License activation & 24h renewal
  async function handleLicenseIssue(req, reply) {
    const branch = authenticateBranchApiKey(req);
    if (!branch) return reply.code(401).send({ error: 'invalid api key' });
    if (branch.license_status === 'suspended') {
      return reply.code(403).send({ error: 'branch license suspended' });
    }
    const machineId = String(req.body?.machine_id || '').trim();
    if (!machineId) {
      return reply.code(400).send({ error: 'machine_id is required' });
    }
    if (branch.machine_id && branch.machine_id !== machineId) {
      return reply.code(409).send({ error: 'api_key is already bound to another machine_id' });
    }

    const { token, claims } = signer.signLicense({
      branchId: branch.id,
      machineId,
      maxDevices: branch.max_devices,
      days: DEFAULT_LICENSE_DAYS,
    });
    store.updateBranchLicense(branch.id, machineId, claims.valid_until);

    return {
      license_token: token,
      claims,
      public_key: signer.publicKeyBase64(),
    };
  }

  fastify.post('/api/license/activate', handleLicenseIssue);
  fastify.post('/api/license/renew', handleLicenseIssue);

  // Paired devices management
  fastify.post('/api/devices/pair', async (req, reply) => {
    const branch = authenticateBranchApiKey(req);
    if (!branch) return reply.code(401).send({ error: 'invalid api key' });
    const name = String(req.body?.name || '').trim();
    const deviceType = String(req.body?.device_type || 'pos').trim();
    if (!name) return reply.code(400).send({ error: 'device name is required' });

    try {
      const dev = store.registerDevice({
        id: randomToken('dev', 6),
        branch_id: branch.id,
        name,
        device_token: randomToken('dtok', 16),
        device_type: deviceType,
      });
      return reply.code(201).send(dev);
    } catch (err) {
      if (err instanceof MaxDevicesReachedError) {
        return reply.code(409).send({ error: err.message });
      }
      throw err;
    }
  });

  fastify.get('/api/devices', async (req, reply) => {
    const branch = authenticateBranchApiKey(req);
    if (!branch) return reply.code(401).send({ error: 'invalid api key' });
    return {
      branch_id: branch.id,
      max_devices: branch.max_devices,
      devices: store.listDevicesByBranch(branch.id),
    };
  });

  fastify.delete('/api/devices/:id', async (req, reply) => {
    const branch = authenticateBranchApiKey(req);
    if (!branch) return reply.code(401).send({ error: 'invalid api key' });
    try {
      store.deleteDevice(branch.id, req.params.id);
      return { deleted: req.params.id };
    } catch (err) {
      if (err instanceof NotFoundError) {
        return reply.code(404).send({ error: 'device not found' });
      }
      throw err;
    }
  });

  fastify.get('/api/status', async (req, reply) => {
    const auth = authenticateBranchOrDevice(req);
    if (!auth) return reply.code(401).send({ error: 'invalid credentials' });
    const { branch } = auth;
    const { api_key: _omit, ...safeBranch } = branch;
    return {
      branch: safeBranch,
      online: hub.isOnline(branch.id),
      printers: store.listPrintersByBranch(branch.id),
      devices: store.listDevicesByBranch(branch.id),
    };
  });

  // Central Admin API (Server UI)
  fastify.get('/api/admin/overview', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: 'invalid admin secret' });
    const branches = store.listBranches();
    let onlineBranches = 0;
    let totalDevices = 0;
    let totalPrinters = 0;

    const details = branches.map((b) => {
      const devices = store.listDevicesByBranch(b.id);
      const printers = store.listPrintersByBranch(b.id);
      const wsOnline = hub.isOnline(b.id);
      if (wsOnline) onlineBranches++;
      totalDevices += devices.length;
      totalPrinters += printers.length;
      return { branch: b, ws_online: wsOnline, devices, printers };
    });

    const mem = process.memoryUsage();
    return {
      summary: {
        total_branches: branches.length,
        online_branches: onlineBranches,
        total_devices: totalDevices,
        total_printers: totalPrinters,
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      },
      branches: details,
    };
  });

  fastify.post('/api/admin/branches', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: 'invalid admin secret' });
    const { id, name, api_key, max_devices } = req.body || {};
    if (!id || !name) {
      return reply.code(400).send({ error: 'id and name are required' });
    }
    const created = store.upsertBranch({
      id: String(id).trim(),
      name: String(name).trim(),
      api_key: api_key ? String(api_key).trim() : randomToken('ap_live', 16),
      license_status: 'active',
      max_devices: Number(max_devices) > 0 ? Number(max_devices) : 5,
    });
    return reply.code(201).send(created);
  });

  fastify.post('/api/admin/branches/:id/status', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: 'invalid admin secret' });
    const status = String(req.body?.license_status || '');
    if (status !== 'active' && status !== 'suspended') {
      return reply.code(400).send({ error: 'license_status must be active or suspended' });
    }
    try {
      store.setBranchLicenseStatus(req.params.id, status);
      return { id: req.params.id, license_status: status };
    } catch (err) {
      if (err instanceof NotFoundError) {
        return reply.code(404).send({ error: 'branch not found' });
      }
      throw err;
    }
  });

  fastify.delete('/api/admin/branches/:id/devices/:deviceId', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: 'invalid admin secret' });
    try {
      store.deleteDevice(req.params.id, req.params.deviceId);
      return { deleted: req.params.deviceId };
    } catch (err) {
      if (err instanceof NotFoundError) {
        return reply.code(404).send({ error: 'device not found' });
      }
      throw err;
    }
  });

  fastify.post('/api/admin/branches/:id/test-print', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: 'invalid admin secret' });
    const alias = String(req.body?.printer_alias || '').trim();
    if (!alias) return reply.code(400).send({ error: 'printer_alias is required' });

    const job = {
      job_id: randomToken('srvtest', 6),
      branch_id: req.params.id,
      printer_alias: alias,
      format: 'escpos_text',
      payload: `=== PRUEBA CLOUD RELAY ===\nSucursal: ${req.params.id}\nImpresora: ${alias}\nFecha: ${new Date().toISOString()}\n`,
      expires_at: Math.floor(Date.now() / 1000) + 60,
      cut: true,
      source: 'server_admin',
    };
    try {
      const ack = await hub.dispatchPrint(req.params.id, job, config.printTimeoutMs);
      return reply.code(200).send(ack);
    } catch (err) {
      return reply.code(503).send({ error: err.message });
    }
  });
}
