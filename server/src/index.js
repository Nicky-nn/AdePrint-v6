import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { OwnerAuth } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const STATIC_FILES = {
  '/': { type: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'index.html')) },
  '/ui/styles.css': { type: 'text/css; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'styles.css')) },
  '/ui/app.js': { type: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'app.js')) },
  '/ui/logo.png': { type: 'image/png', body: fs.readFileSync(path.join(UI_DIR, 'logo.png')) },
};

const MAX_RECENT_JOBS = 50;

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function setCORS(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Device-Token, X-Agent-ID, X-Station-ID, X-Device-ID');
}

function sendJSON(res, code, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(body);
}

function readJSONBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function isHTTPSRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
}

export function createServer(customOpts = {}) {
  const opts = {
    port: Number(process.env.ADEPRINT_SERVER_PORT || 8080),
    host: process.env.ADEPRINT_SERVER_HOST || '0.0.0.0',
    dataDir: process.env.ADEPRINT_DATA_DIR || './data',
    printTimeoutMs: Number(process.env.ADEPRINT_PRINT_TIMEOUT_MS || 25000),
    maxPayloadBytes: Number(process.env.ADEPRINT_MAX_PAYLOAD_BYTES || 25 * 1024 * 1024),
    maxBufferedBytes: Number(process.env.ADEPRINT_MAX_BUFFERED_BYTES || 16 * 1024 * 1024),
    maxInflight: Number(process.env.ADEPRINT_MAX_INFLIGHT || 10),
    maxQueueSize: Number(process.env.ADEPRINT_MAX_QUEUE_SIZE || 500),
    pingIntervalMs: Number(process.env.ADEPRINT_PING_INTERVAL_MS || 25000),
    pongTimeoutMs: Number(process.env.ADEPRINT_PONG_TIMEOUT_MS || 55000),
    ...customOpts,
  };

  const auth = new OwnerAuth(opts.dataDir);

  // Multi-agent Map: agentId -> { id, socket, lastPongAt, connectedAt, lanIP, lanPort, printers, pending: Map, waitQueue: [] }
  const agents = new Map();
  const recentJobs = []; // newest first

  function recordJob(job) {
    const idx = recentJobs.findIndex((j) => j.job_id === job.job_id);
    if (idx >= 0) {
      recentJobs[idx] = { ...recentJobs[idx], ...job };
    } else {
      recentJobs.unshift(job);
      if (recentJobs.length > MAX_RECENT_JOBS) recentJobs.length = MAX_RECENT_JOBS;
    }
  }

  function isOnline(ag) {
    return Boolean(ag && ag.socket && ag.socket.readyState === 1);
  }

  function onlineAgents() {
    const out = [];
    for (const ag of agents.values()) {
      if (isOnline(ag)) out.push(ag);
    }
    return out;
  }

  function resolveTargetAgent(requestedAgentId) {
    const id = String(requestedAgentId || '').trim();
    if (id) {
      const ag = agents.get(id);
      if (!isOnline(ag)) {
        throw Object.assign(new Error(`agente "${id}" desconectado`), { statusCode: 503 });
      }
      return ag;
    }
    const live = onlineAgents();
    if (live.length === 0) {
      throw Object.assign(new Error('ningún agente conectado'), { statusCode: 503 });
    }
    if (live.length === 1) {
      return live[0];
    }
    throw Object.assign(
      new Error('hay múltiples agentes conectados: enviá "agent_id" para indicar a cuál imprimir'),
      { statusCode: 400 }
    );
  }

  function teardownAgent(ag) {
    if (!ag) return;
    if (agents.get(ag.id) === ag) {
      agents.delete(ag.id);
    }
    for (const [reqId, entry] of ag.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
      ag.pending.delete(reqId);
    }
    while (ag.waitQueue.length > 0) {
      const q = ag.waitQueue.shift();
      recordJob({ job_id: q.job.job_id, status: 'error', detail: 'agente desconectado', updated_at: Math.floor(Date.now() / 1000) });
      q.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    try {
      ag.socket.terminate();
    } catch {
      // ignore
    }
  }

  function drainQueue(ag) {
    if (!isOnline(ag)) return;
    while (
      ag.waitQueue.length > 0 &&
      ag.pending.size < opts.maxInflight &&
      ag.socket.bufferedAmount <= opts.maxBufferedBytes
    ) {
      const item = ag.waitQueue.shift();
      sendOverWS(ag, item.job, item.resolve, item.reject);
    }
  }

  function sendOverWS(ag, job, resolve, reject) {
    const reqId = randomId('req');
    const frame = JSON.stringify({ type: 'print_job', request_id: reqId, job });

    recordJob({
      job_id: job.job_id,
      agent_id: ag.id,
      printer_alias: job.printer_alias || '(predeterminada)',
      source: job.source || 'web',
      status: 'sending',
      detail: job.url ? 'URL' : 'Trabajo',
      updated_at: Math.floor(Date.now() / 1000),
    });

    const timer = setTimeout(() => {
      ag.pending.delete(reqId);
      recordJob({ job_id: job.job_id, status: 'error', detail: 'tiempo agotado', updated_at: Math.floor(Date.now() / 1000) });
      reject(Object.assign(new Error('tiempo de espera agotado'), { statusCode: 504 }));
      drainQueue(ag);
    }, opts.printTimeoutMs);

    ag.pending.set(reqId, { resolve, reject, timer, jobId: job.job_id });

    ag.socket.send(frame, (err) => {
      if (err) {
        clearTimeout(timer);
        ag.pending.delete(reqId);
        recordJob({ job_id: job.job_id, status: 'error', detail: 'error de envío', updated_at: Math.floor(Date.now() / 1000) });
        reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
        drainQueue(ag);
      }
    });
  }

  function dispatchPrint(ag, job) {
    if (!isOnline(ag)) {
      return Promise.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    if (ag.waitQueue.length >= opts.maxQueueSize) {
      return Promise.reject(Object.assign(new Error('cola de impresión llena'), { statusCode: 503 }));
    }
    return new Promise((resolve, reject) => {
      if (ag.pending.size < opts.maxInflight && ag.socket.bufferedAmount <= opts.maxBufferedBytes) {
        sendOverWS(ag, job, resolve, reject);
      } else {
        recordJob({
          job_id: job.job_id,
          agent_id: ag.id,
          printer_alias: job.printer_alias || '(predeterminada)',
          source: job.source || 'web',
          status: 'queued',
          detail: `En cola (#${ag.waitQueue.length + 1})`,
          updated_at: Math.floor(Date.now() / 1000),
        });
        ag.waitQueue.push({ job, resolve, reject });
      }
    });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: opts.maxPayloadBytes });

  wss.on('connection', (socket, req) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const agentId = String(
      urlObj.searchParams.get('agent_id') || req.headers['x-agent-id'] || 'default'
    ).trim() || 'default';

    const existing = agents.get(agentId);
    if (existing) teardownAgent(existing);

    const ag = {
      id: agentId,
      socket,
      lastPongAt: Date.now(),
      connectedAt: Math.floor(Date.now() / 1000),
      lanIP: '',
      lanPort: 7777,
      printers: [],
      pending: new Map(),
      waitQueue: [],
    };
    agents.set(agentId, ag);

    socket.on('pong', () => {
      ag.lastPongAt = Date.now();
    });

    socket.on('message', (rawBuf) => {
      let env;
      try {
        env = JSON.parse(rawBuf.toString('utf8'));
      } catch {
        return;
      }

      if (env.type === 'print_ack' && env.request_id) {
        const entry = ag.pending.get(env.request_id);
        if (entry) {
          clearTimeout(entry.timer);
          ag.pending.delete(env.request_id);
          const ack = {
            request_id: env.request_id,
            agent_id: ag.id,
            job_id: env.job_id || entry.jobId,
            status: env.status || 'error',
            error: env.error || '',
          };
          recordJob({
            job_id: ack.job_id,
            status: ack.status,
            detail: ack.error || 'OK',
            updated_at: Math.floor(Date.now() / 1000),
          });
          entry.resolve(ack);
          drainQueue(ag);
        }
        return;
      }

      if (env.type === 'printer_status' && Array.isArray(env.printers)) {
        const byAlias = new Map(ag.printers.map((p) => [p.alias, p]));
        for (const p of env.printers) {
          if (p && p.alias) {
            byAlias.set(p.alias, {
              alias: p.alias,
              driver_type: p.driver_type || 'escpos_tcp',
              status: p.status || 'online',
              detail: p.detail || '',
            });
          }
        }
        ag.printers = Array.from(byAlias.values());
        return;
      }

      if (env.type === 'lan_info' && env.lan_ip) {
        ag.lanIP = String(env.lan_ip);
        ag.lanPort = Number(env.lan_port || 7777);
      }
    });

    socket.on('close', () => teardownAgent(ag));
    socket.on('error', () => teardownAgent(ag));
  });

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const ag of agents.values()) {
      if (now - ag.lastPongAt > opts.pongTimeoutMs || !isOnline(ag)) {
        teardownAgent(ag);
        continue;
      }
      try {
        ag.socket.ping();
      } catch {
        teardownAgent(ag);
      }
    }
  }, opts.pingIntervalMs);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    setCORS(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // Static UI assets (no-cache so redeploys never load stale CSS/JS)
    if (req.method === 'GET' && STATIC_FILES[pathname]) {
      const asset = STATIC_FILES[pathname];
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });
      res.end(asset.body);
      return;
    }

    // Auth status (public so UI knows whether to show Setup, Login, or Dashboard)
    if (req.method === 'GET' && pathname === '/api/auth/status') {
      const session = auth.verifyRequest(req);
      sendJSON(res, 200, {
        configured: auth.isConfigured(),
        authenticated: Boolean(session),
        email: session ? session.email : '',
      });
      return;
    }

    // First-time Superadmin Owner setup (only works once)
    if (req.method === 'POST' && pathname === '/api/auth/setup') {
      try {
        const body = await readJSONBody(req, 16 * 1024);
        const { email } = auth.setupOwner(body.email, body.password);
        const cookie = auth.createSessionCookie(email, isHTTPSRequest(req));
        sendJSON(res, 201, { status: 'configured', email }, { 'Set-Cookie': cookie });
      } catch (err) {
        const code = err.message.includes('ya está configurado') ? 409 : 400;
        sendJSON(res, code, { error: err.message });
      }
      return;
    }

    // Superadmin Owner login
    if (req.method === 'POST' && pathname === '/api/auth/login') {
      try {
        const body = await readJSONBody(req, 16 * 1024);
        const result = auth.verifyLogin(body.email, body.password);
        if (!result) {
          sendJSON(res, 401, { error: 'correo o contraseña incorrectos' });
          return;
        }
        const cookie = auth.createSessionCookie(result.email, isHTTPSRequest(req));
        sendJSON(res, 200, { status: 'ok', email: result.email }, { 'Set-Cookie': cookie });
      } catch (err) {
        sendJSON(res, 400, { error: err.message });
      }
      return;
    }

    // Superadmin logout
    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      sendJSON(res, 200, { status: 'logged_out' }, { 'Set-Cookie': auth.clearSessionCookie() });
      return;
    }

    // Health check
    if (req.method === 'GET' && pathname === '/healthz') {
      const mem = process.memoryUsage();
      sendJSON(res, 200, {
        status: 'ok',
        agents_online: onlineAgents().length,
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        uptime_s: Math.floor(process.uptime()),
      });
      return;
    }

    // Protected Superadmin live dashboard state
    if (req.method === 'GET' && pathname === '/api/live') {
      const session = auth.verifyRequest(req);
      if (!session) {
        sendJSON(res, 401, { error: 'iniciá sesión como dueño' });
        return;
      }
      const mem = process.memoryUsage();
      const liveList = onlineAgents().map((ag) => ({
        agent_id: ag.id,
        lan_ip: ag.lanIP,
        lan_url: ag.lanIP ? `http://${ag.lanIP}:${ag.lanPort}` : '',
        printers: ag.printers,
        sending_count: ag.pending.size,
        queued_count: ag.waitQueue.length,
        connected_at: ag.connectedAt,
      }));
      const totalSending = liveList.reduce((acc, a) => acc + a.sending_count, 0);
      const totalQueued = liveList.reduce((acc, a) => acc + a.queued_count, 0);

      sendJSON(res, 200, {
        owner_email: session.email,
        agents_online: liveList.length,
        agents: liveList,
        sending_count: totalSending,
        queued_count: totalQueued,
        recent_jobs: recentJobs,
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        uptime_s: Math.floor(process.uptime()),
      });
      return;
    }

    // Protected Superadmin quick test print
    if (req.method === 'POST' && pathname === '/api/test-print') {
      if (!auth.verifyRequest(req)) {
        sendJSON(res, 401, { error: 'iniciá sesión como dueño' });
        return;
      }
      let body = {};
      try {
        body = await readJSONBody(req, 64 * 1024);
      } catch {
        // ignore
      }
      try {
        const ag = resolveTargetAgent(body.agent_id);
        const job = {
          job_id: randomId('test'),
          printer_alias: String(body.printer_alias || '').trim(),
          format: 'escpos_text',
          payload: `==============================\n      ADEPRINT v6.0 CLOUD\n==============================\nAgente: ${ag.id}\nFecha:  ${new Date().toISOString()}\nEstado: OK\n==============================\n`,
          cut: true,
          source: 'superadmin',
        };
        const ack = await dispatchPrint(ag, job);
        sendJSON(res, 200, ack);
      } catch (err) {
        sendJSON(res, err.statusCode || 503, { error: err.message });
      }
      return;
    }

    // Open printers listing (optional ?agent_id=...)
    if (req.method === 'GET' && pathname === '/printers') {
      const reqAgentId = urlObj.searchParams.get('agent_id') || req.headers['x-agent-id'] || '';
      if (reqAgentId) {
        const ag = agents.get(String(reqAgentId).trim());
        sendJSON(res, 200, {
          agent_id: reqAgentId,
          online: isOnline(ag),
          lan_ip: ag?.lanIP || '',
          lan_url: ag?.lanIP ? `http://${ag.lanIP}:${ag.lanPort}` : '',
          printers: ag?.printers || [],
        });
        return;
      }
      const live = onlineAgents();
      sendJSON(res, 200, {
        online: live.length > 0,
        agents: live.map((ag) => ({
          agent_id: ag.id,
          lan_ip: ag.lanIP,
          lan_url: ag.lanIP ? `http://${ag.lanIP}:${ag.lanPort}` : '',
          printers: ag.printers,
        })),
      });
      return;
    }

    // Compatibility LAN info endpoint for POS SDK
    if (req.method === 'GET' && pathname === '/api/branch/lan-info') {
      const reqAgentId = urlObj.searchParams.get('agent_id') || req.headers['x-agent-id'] || '';
      const ag = reqAgentId ? agents.get(String(reqAgentId).trim()) : onlineAgents()[0];
      sendJSON(res, 200, {
        agent_id: ag?.id || '',
        online: isOnline(ag),
        lan_ip: ag?.lanIP || '',
        lan_port: ag?.lanPort || 7777,
        lan_url: ag?.lanIP ? `http://${ag.lanIP}:${ag.lanPort}` : '',
      });
      return;
    }

    // Smart open-access POST /print routed strictly to target agent_id
    if (req.method === 'POST' && pathname === '/print') {
      let body;
      try {
        body = await readJSONBody(req, opts.maxPayloadBytes);
      } catch (err) {
        sendJSON(res, 400, { error: err.message });
        return;
      }

      if (!body.payload && !body.url) {
        sendJSON(res, 400, { error: 'payload or url is required' });
        return;
      }

      let ag;
      try {
        ag = resolveTargetAgent(body.agent_id || req.headers['x-agent-id']);
      } catch (err) {
        sendJSON(res, err.statusCode || 503, { error: err.message });
        return;
      }

      const job = {
        ...body,
        job_id: body.job_id || randomId('job'),
        printer_alias: body.printer_alias || '',
        source: body.source || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'web',
      };

      try {
        const ack = await dispatchPrint(ag, job);
        const code = ack.status === 'error' || ack.status === 'expired' ? 422 : 200;
        sendJSON(res, code, ack);
      } catch (err) {
        sendJSON(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    sendJSON(res, 404, { error: 'not found' });
  });

  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  async function listen() {
    await new Promise((resolve) => server.listen(opts.port, opts.host, resolve));
    const addr = server.address();
    return typeof addr === 'string' ? addr : `http://${addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address}:${addr.port}`;
  }

  async function close() {
    clearInterval(heartbeat);
    for (const ag of agents.values()) {
      teardownAgent(ag);
    }
    wss.close();
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, listen, close };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = createServer();
  app.listen().then((url) => {
    const rss = Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
    console.log(`AdePrint Server v6.0 listening on ${url} (RSS: ${rss} MB)`);
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
