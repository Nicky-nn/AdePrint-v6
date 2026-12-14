import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const STATIC_FILES = {
  '/': { type: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'index.html')) },
  '/ui/styles.css': { type: 'text/css; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'styles.css')) },
  '/ui/app.js': { type: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'app.js')) },
  '/ui/logo.png': { type: 'image/png', body: fs.readFileSync(path.join(UI_DIR, 'logo.png')) },
};

const MAX_RECENT_JOBS = 40;

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function setCORS(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Device-Token, X-Station-ID, X-Device-ID');
}

function sendJSON(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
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

export function createServer(customOpts = {}) {
  const opts = {
    port: Number(process.env.ADEPRINT_SERVER_PORT || 8080),
    host: process.env.ADEPRINT_SERVER_HOST || '0.0.0.0',
    printTimeoutMs: Number(process.env.ADEPRINT_PRINT_TIMEOUT_MS || 25000),
    maxPayloadBytes: Number(process.env.ADEPRINT_MAX_PAYLOAD_BYTES || 25 * 1024 * 1024),
    maxBufferedBytes: Number(process.env.ADEPRINT_MAX_BUFFERED_BYTES || 16 * 1024 * 1024),
    maxInflight: Number(process.env.ADEPRINT_MAX_INFLIGHT || 10),
    maxQueueSize: Number(process.env.ADEPRINT_MAX_QUEUE_SIZE || 500),
    pingIntervalMs: Number(process.env.ADEPRINT_PING_INTERVAL_MS || 25000),
    pongTimeoutMs: Number(process.env.ADEPRINT_PONG_TIMEOUT_MS || 55000),
    ...customOpts,
  };

  // Pure in-memory state (ultra low RAM, zero DB overhead)
  let agent = null; // { socket, lastPongAt, connectedAt, pending: Map<reqId, {resolve, reject, timer, jobId}> }
  let lanInfo = { ip: '', port: 7777 };
  let printers = [];
  const recentJobs = []; // newest first
  const waitQueue = []; // FIFO queue when inflight >= maxInflight

  function recordJob(job) {
    const idx = recentJobs.findIndex((j) => j.job_id === job.job_id);
    if (idx >= 0) {
      recentJobs[idx] = { ...recentJobs[idx], ...job };
    } else {
      recentJobs.unshift(job);
      if (recentJobs.length > MAX_RECENT_JOBS) recentJobs.length = MAX_RECENT_JOBS;
    }
  }

  function isAgentOnline() {
    return Boolean(agent && agent.socket.readyState === 1);
  }

  function teardownAgent(target) {
    if (!target) return;
    if (agent === target) {
      agent = null;
      printers = printers.map((p) => ({ ...p, status: 'offline' }));
    }
    for (const [reqId, entry] of target.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
      target.pending.delete(reqId);
    }
    while (waitQueue.length > 0) {
      const q = waitQueue.shift();
      recordJob({ job_id: q.job.job_id, status: 'error', detail: 'agente desconectado', updated_at: Math.floor(Date.now() / 1000) });
      q.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    try {
      target.socket.terminate();
    } catch {
      // ignore
    }
  }

  function drainQueue() {
    if (!isAgentOnline()) return;
    const currentAgent = agent;
    while (
      waitQueue.length > 0 &&
      currentAgent.pending.size < opts.maxInflight &&
      currentAgent.socket.bufferedAmount <= opts.maxBufferedBytes
    ) {
      const item = waitQueue.shift();
      sendOverWS(currentAgent, item.job, item.resolve, item.reject);
    }
  }

  function sendOverWS(currentAgent, job, resolve, reject) {
    const reqId = randomId('req');
    const frame = JSON.stringify({ type: 'print_job', request_id: reqId, job });

    recordJob({
      job_id: job.job_id,
      printer_alias: job.printer_alias || '(predeterminada)',
      source: job.source || 'web',
      status: 'sending',
      detail: job.url ? 'URL' : 'Trabajo',
      updated_at: Math.floor(Date.now() / 1000),
    });

    const timer = setTimeout(() => {
      currentAgent.pending.delete(reqId);
      recordJob({ job_id: job.job_id, status: 'error', detail: 'tiempo agotado', updated_at: Math.floor(Date.now() / 1000) });
      reject(Object.assign(new Error('tiempo de espera agotado'), { statusCode: 504 }));
      drainQueue();
    }, opts.printTimeoutMs);

    currentAgent.pending.set(reqId, { resolve, reject, timer, jobId: job.job_id });

    currentAgent.socket.send(frame, (err) => {
      if (err) {
        clearTimeout(timer);
        currentAgent.pending.delete(reqId);
        recordJob({ job_id: job.job_id, status: 'error', detail: 'error de envío', updated_at: Math.floor(Date.now() / 1000) });
        reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
        drainQueue();
      }
    });
  }

  function dispatchPrint(job) {
    if (!isAgentOnline()) {
      return Promise.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    if (waitQueue.length >= opts.maxQueueSize) {
      return Promise.reject(Object.assign(new Error('cola de impresión llena'), { statusCode: 503 }));
    }
    return new Promise((resolve, reject) => {
      const currentAgent = agent;
      if (
        currentAgent.pending.size < opts.maxInflight &&
        currentAgent.socket.bufferedAmount <= opts.maxBufferedBytes
      ) {
        sendOverWS(currentAgent, job, resolve, reject);
      } else {
        // Queue in FIFO order so no print job is dropped during bursts
        recordJob({
          job_id: job.job_id,
          printer_alias: job.printer_alias || '(predeterminada)',
          source: job.source || 'web',
          status: 'queued',
          detail: `En cola (#${waitQueue.length + 1})`,
          updated_at: Math.floor(Date.now() / 1000),
        });
        waitQueue.push({ job, resolve, reject });
      }
    });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: opts.maxPayloadBytes });

  wss.on('connection', (socket) => {
    if (agent) teardownAgent(agent);

    const conn = {
      socket,
      lastPongAt: Date.now(),
      connectedAt: Math.floor(Date.now() / 1000),
      pending: new Map(),
    };
    agent = conn;

    socket.on('pong', () => {
      conn.lastPongAt = Date.now();
    });

    socket.on('message', (rawBuf) => {
      let env;
      try {
        env = JSON.parse(rawBuf.toString('utf8'));
      } catch {
        return;
      }

      if (env.type === 'print_ack' && env.request_id) {
        const entry = conn.pending.get(env.request_id);
        if (entry) {
          clearTimeout(entry.timer);
          conn.pending.delete(env.request_id);
          const ack = {
            request_id: env.request_id,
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
          drainQueue();
        }
        return;
      }

      if (env.type === 'printer_status' && Array.isArray(env.printers)) {
        const byAlias = new Map(printers.map((p) => [p.alias, p]));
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
        printers = Array.from(byAlias.values());
        return;
      }

      if (env.type === 'lan_info' && env.lan_ip) {
        lanInfo = { ip: String(env.lan_ip), port: Number(env.lan_port || 7777) };
      }
    });

    socket.on('close', () => teardownAgent(conn));
    socket.on('error', () => teardownAgent(conn));
  });

  const heartbeat = setInterval(() => {
    if (!agent) return;
    if (Date.now() - agent.lastPongAt > opts.pongTimeoutMs) {
      teardownAgent(agent);
      return;
    }
    if (agent.socket.readyState === 1) {
      try {
        agent.socket.ping();
      } catch {
        teardownAgent(agent);
      }
    } else {
      teardownAgent(agent);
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

    // Health check
    if (req.method === 'GET' && pathname === '/healthz') {
      const mem = process.memoryUsage();
      sendJSON(res, 200, {
        status: 'ok',
        agent_online: isAgentOnline(),
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        uptime_s: Math.floor(process.uptime()),
      });
      return;
    }

    // Live dashboard state
    if (req.method === 'GET' && pathname === '/api/live') {
      const mem = process.memoryUsage();
      const activeSending = agent ? agent.pending.size : 0;
      sendJSON(res, 200, {
        agent_online: isAgentOnline(),
        sending_count: activeSending,
        queued_count: waitQueue.length,
        lan_ip: lanInfo.ip,
        lan_url: lanInfo.ip ? `http://${lanInfo.ip}:${lanInfo.port}` : '',
        printers,
        recent_jobs: recentJobs,
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        uptime_s: Math.floor(process.uptime()),
      });
      return;
    }

    // Public printers list
    if (req.method === 'GET' && pathname === '/printers') {
      sendJSON(res, 200, {
        online: isAgentOnline(),
        lan_ip: lanInfo.ip,
        lan_url: lanInfo.ip ? `http://${lanInfo.ip}:${lanInfo.port}` : '',
        printers,
      });
      return;
    }

    // Compatibility LAN info endpoint for POS SDK
    if (req.method === 'GET' && pathname === '/api/branch/lan-info') {
      sendJSON(res, 200, {
        online: isAgentOnline(),
        lan_ip: lanInfo.ip,
        lan_port: lanInfo.port,
        lan_url: lanInfo.ip ? `http://${lanInfo.ip}:${lanInfo.port}` : '',
      });
      return;
    }

    // Smart open-access POST /print (PDF URL, Image URL, Base64, Text -> Agent)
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

      const job = {
        ...body,
        job_id: body.job_id || randomId('job'),
        printer_alias: body.printer_alias || '',
        source: body.source || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'web',
      };

      try {
        const ack = await dispatchPrint(job);
        const code = ack.status === 'error' || ack.status === 'expired' ? 422 : 200;
        sendJSON(res, code, ack);
      } catch (err) {
        sendJSON(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    // Quick test print from Server UI
    if (req.method === 'POST' && pathname === '/api/test-print') {
      let body = {};
      try {
        body = await readJSONBody(req, 64 * 1024);
      } catch {
        // ignore
      }
      const alias = String(body.printer_alias || '').trim();
      const job = {
        job_id: randomId('test'),
        printer_alias: alias,
        format: 'escpos_text',
        payload: `==============================\n      ADEPRINT v6.0 CLOUD\n==============================\nPrueba enviada desde servidor\nFecha: ${new Date().toISOString()}\nEstado: OK\n==============================\n`,
        cut: true,
        source: 'server_test',
      };
      try {
        const ack = await dispatchPrint(job);
        sendJSON(res, 200, ack);
      } catch (err) {
        sendJSON(res, err.statusCode || 503, { error: err.message });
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
    if (agent) teardownAgent(agent);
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
