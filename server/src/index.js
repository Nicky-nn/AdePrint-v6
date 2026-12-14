import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { OwnerAuth } from './auth.js';
import { UserStore } from './users.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const STATIC_FILES = {
  '/': { type: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'index.html')) },
  '/ui/styles.css': { type: 'text/css; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'styles.css')) },
  '/ui/app.js': { type: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(UI_DIR, 'app.js')) },
  '/ui/logo.png': { type: 'image/png', body: fs.readFileSync(path.join(UI_DIR, 'logo.png')) },
};

const MAX_RECENT_JOBS = 200;

const REMOTE_CLIENT_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AdePrint — Cliente Móvil / Nube</title>
  <link rel="icon" type="image/png" href="/ui/logo.png" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f6f8; color: #14161b; padding: 20px; }
    .card { max-width: 440px; margin: 20px auto; background: #fff; border: 1px solid #e6e8ee; border-radius: 16px; padding: 22px; box-shadow: 0 8px 24px rgba(15,23,42,.06); }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    h1 { margin: 0; font-size: 17px; }
    .pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #ecfdf3; color: #15803d; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
    label { display: block; font-size: 12px; font-weight: 600; color: #525866; margin: 12px 0 5px; }
    select, textarea, input[type="url"] { width: 100%; padding: 10px; border-radius: 10px; border: 1px solid #d3d7e0; font-family: inherit; font-size: 13.5px; }
    .tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 12px 0 6px; }
    .tab { padding: 8px; border: 1px solid #d3d7e0; border-radius: 9px; background: #f9fafb; color: #525866; font-size: 12.5px; font-weight: 600; cursor: pointer; }
    .tab.active { background: #181a1f; color: #fff; border-color: #181a1f; }
    .pane { display: none; }
    .pane.active { display: block; }
    button.primary { margin-top: 14px; width: 100%; padding: 11px; border: none; border-radius: 10px; background: #181a1f; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    button.primary:disabled { opacity: .45; }
    .msg { margin-top: 12px; font-size: 12.5px; color: #525866; text-align: center; }
    .msg.ok { color: #15803d; }
    .msg.err { color: #dc2626; }
  </style>
</head>
<body>
  <div class="card">
    <div class="top">
      <h1>AdePrint · Datos Móviles</h1>
      <span class="pill" id="status-pill"><span class="dot" id="status-dot"></span><span id="status-text">Verificando...</span></span>
    </div>
    <p id="device-info" style="margin:0 0 10px;font-size:13px;color:#525866;">Verificando vinculación con AdePrint...</p>
    <label for="printer">Impresora destino</label>
    <select id="printer"><option value="">Cargando impresoras...</option></select>
    <div class="tabs">
      <button type="button" class="tab active" data-mode="text">Texto</button>
      <button type="button" class="tab" data-mode="url">URL (PDF / Img)</button>
    </div>
    <div class="pane active" id="pane-text">
      <label for="text">Texto de prueba</label>
      <textarea id="text" rows="4">PRUEBA DESDE DATOS MOVILES (4G)
AdePrint v6.0 - Nube OK</textarea>
    </div>
    <div class="pane" id="pane-url">
      <label for="url-input">URL directa de PDF o Imagen</label>
      <input type="url" id="url-input" placeholder="https://ejemplo.com/documento.pdf" />
    </div>
    <button class="primary" id="send-btn" disabled>Imprimir ahora</button>
    <div id="msg" class="msg"></div>
  </div>
  <script>
    const params = new URLSearchParams(location.search);
    const agentId = params.get('agent') || '';
    const stationId = params.get('station') || '';
    let stationName = params.get('name') || '';
    let mode = 'text';
    let deviceId = localStorage.getItem('adeprint_device_id') || '';
    if (!deviceId) {
      deviceId = 'dev_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      localStorage.setItem('adeprint_device_id', deviceId);
    }
    let boundOk = false;

    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('pane-' + mode).classList.add('active');
      });
    });

    function setBlocked(reason) {
      boundOk = false;
      document.getElementById('send-btn').disabled = true;
      const pill = document.getElementById('status-pill');
      pill.style.background = '#fef2f2';
      pill.style.color = '#dc2626';
      document.getElementById('status-dot').style.background = '#dc2626';
      document.getElementById('status-text').textContent = 'Bloqueado';
      const info = document.getElementById('device-info');
      info.style.color = '#dc2626';
      info.textContent = reason;
    }

    async function ping() {
      if (!stationId) {
        setBlocked('Enlace inválido: copiá el enlace desde AdePrint.');
        return;
      }
      try {
        const res = await fetch('/api/remote/ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Station-ID': stationId, 'X-Device-ID': deviceId },
          body: JSON.stringify({ agent_id: agentId, station_id: stationId, device_id: deviceId })
        });
        const info = await res.json();
        if (!res.ok) {
          setBlocked(info.error || 'Dispositivo no autorizado');
          return;
        }
        boundOk = true;
        if (info.station_name) stationName = info.station_name;
        document.getElementById('status-text').textContent = 'Vinculado (4G)';
        document.getElementById('device-info').textContent =
          'Equipo: ' + stationName + ' (' + (info.device_model || 'Móvil') + ') · Vía Nube';
        if (document.getElementById('printer').value) {
          document.getElementById('send-btn').disabled = false;
        }
      } catch {
        setBlocked('Sin conexión con el servidor de AdePrint.');
      }
    }

    async function loadPrinters() {
      const sel = document.getElementById('printer');
      try {
        const q = agentId ? ('?agent_id=' + encodeURIComponent(agentId)) : '';
        const res = await fetch('/printers' + q);
        const data = await res.json();
        const list = data.printers || (data.agents && data.agents[0] && data.agents[0].printers) || [];
        if (!list.length) {
          sel.innerHTML = '<option value="">Sin impresoras en línea</option>';
          document.getElementById('send-btn').disabled = true;
          return;
        }
        sel.innerHTML = list.map(p => '<option value="' + p.alias + '">' + p.alias + '</option>').join('');
        if (boundOk) document.getElementById('send-btn').disabled = false;
      } catch {
        sel.innerHTML = '<option value="">Error al cargar impresoras</option>';
      }
    }

    document.getElementById('send-btn').addEventListener('click', async () => {
      if (!boundOk) return;
      const alias = document.getElementById('printer').value;
      const msg = document.getElementById('msg');
      if (!alias) return;
      msg.className = 'msg';
      msg.textContent = 'Enviando por nube...';
      try {
        const body = { agent_id: agentId || undefined, printer_alias: alias, source: stationName };
        if (mode === 'url') {
          body.url = document.getElementById('url-input').value.trim();
          if (!body.url) throw new Error('Pegá una URL de PDF o imagen');
        } else {
          body.payload = document.getElementById('text').value + '\nEquipo: ' + stationName + '\n';
        }
        const res = await fetch('/print', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Station-ID': stationId, 'X-Device-ID': deviceId },
          body: JSON.stringify(body)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Error');
        msg.className = 'msg ok';
        msg.textContent = 'Impreso correctamente (' + data.status + ')';
        ping();
      } catch (e) {
        msg.className = 'msg err';
        msg.textContent = 'Error: ' + e.message;
      }
    });

    ping().then(loadPrinters);
    setInterval(ping, 20000);
  </script>
</body>
</html>`;

function extractClientIP(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (real) return String(real).split(',')[0].trim();
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

function buildHourlyStats(jobs) {
  const now = new Date();
  const buckets = [];
  const byKey = new Map();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 3600 * 1000);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
    const label = `${String(d.getHours()).padStart(2, '0')}h`;
    const item = { label, count: 0 };
    buckets.push(item);
    byKey.set(key, item);
  }
  let printed = 0;
  let lan = 0;
  let cloud = 0;
  for (const j of jobs) {
    if (j.status === 'printed') printed++;
    if (j.channel === 'lan' || j.channel === 'local') lan++;
    else cloud++;
    if (j.updated_at) {
      const d = new Date(j.updated_at * 1000);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
      const b = byKey.get(key);
      if (b) b.count++;
    }
  }
  return { hourly: buckets, printed, lan, cloud };
}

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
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
  const users = new UserStore(opts.dataDir, auth.masterKey);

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
      sendOverWS(ag, item.job, item.resolve, item.reject, item.meta || {});
    }
  }

  function sendOverWS(ag, job, resolve, reject, meta = {}) {
    const reqId = randomId('req');
    const frame = JSON.stringify({
      type: 'print_job',
      request_id: reqId,
      job,
      station_id: meta.station_id || '',
      device_id: meta.device_id || '',
      user_agent: meta.user_agent || '',
      client_ip: meta.client_ip || '',
      panel_test: Boolean(meta.panel_test),
    });

    recordJob({
      job_id: job.job_id,
      user_id: ag.user?.id || '',
      agent_id: ag.id,
      printer_alias: job.printer_alias || '(predeterminada)',
      source: job.source || 'web',
      client_ip: job.client_ip || '',
      channel: 'cloud',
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

  function dispatchPrint(ag, job, meta = {}) {
    if (!isOnline(ag)) {
      return Promise.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    if (ag.waitQueue.length >= opts.maxQueueSize) {
      return Promise.reject(Object.assign(new Error('cola de impresión llena'), { statusCode: 503 }));
    }
    return new Promise((resolve, reject) => {
      if (ag.pending.size < opts.maxInflight && ag.socket.bufferedAmount <= opts.maxBufferedBytes) {
        sendOverWS(ag, job, resolve, reject, meta);
      } else {
        recordJob({
          job_id: job.job_id,
          user_id: ag.user?.id || '',
          agent_id: ag.id,
          printer_alias: job.printer_alias || '(predeterminada)',
          source: job.source || 'web',
          client_ip: job.client_ip || '',
          channel: 'cloud',
          status: 'queued',
          detail: `En cola (#${ag.waitQueue.length + 1})`,
          updated_at: Math.floor(Date.now() / 1000),
        });
        ag.waitQueue.push({ job, resolve, reject, meta });
      }
    });
  }

  function verifyStationOverWS(ag, { station_id, device_id, user_agent, client_ip }) {
    if (!isOnline(ag)) {
      return Promise.reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
    }
    const reqId = randomId('ver');
    const frame = JSON.stringify({
      type: 'station_verify',
      request_id: reqId,
      station_id,
      device_id,
      user_agent,
      client_ip,
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ag.pending.delete(reqId);
        reject(Object.assign(new Error('tiempo agotado verificando equipo'), { statusCode: 504 }));
      }, 8000);
      ag.pending.set(reqId, { resolve, reject, timer, jobId: '' });
      ag.socket.send(frame, (err) => {
        if (err) {
          clearTimeout(timer);
          ag.pending.delete(reqId);
          reject(Object.assign(new Error('agente desconectado'), { statusCode: 503 }));
        }
      });
    });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: opts.maxPayloadBytes });

  wss.on('connection', (socket, req) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const agentId = String(
      urlObj.searchParams.get('agent_id') || req.headers['x-agent-id'] || 'default'
    ).trim() || 'default';
    const rawToken = String(
      req.headers['x-api-key'] || urlObj.searchParams.get('token') || urlObj.searchParams.get('api_key') || ''
    ).trim();

    let verifiedUser = null;
    if (rawToken) {
      const verified = users.verifyToken(rawToken);
      if (!verified) {
        socket.close(4001, 'token inválido, vencido o suspendido');
        return;
      }
      verifiedUser = verified.user;
    }

    const existing = agents.get(agentId);
    if (existing) teardownAgent(existing);

    const ag = {
      id: agentId,
      user: verifiedUser,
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

    if (verifiedUser) {
      try {
        socket.send(JSON.stringify({
          type: 'welcome',
          user_id: verifiedUser.id,
          user_name: verifiedUser.name,
          user_email: verifiedUser.email,
          max_devices: verifiedUser.max_devices,
          max_printers: verifiedUser.max_printers,
          expires_at: verifiedUser.expires_at || 0,
        }));
      } catch {
        // ignore
      }
    }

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

      if (env.type === 'station_verify_ack' && env.request_id) {
        const entry = ag.pending.get(env.request_id);
        if (entry) {
          clearTimeout(entry.timer);
          ag.pending.delete(env.request_id);
          entry.resolve({
            ok: Boolean(env.ok),
            error: env.error || '',
            station_name: env.station_name || '',
            device_model: env.device_model || '',
          });
        }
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
        return;
      }

      if (env.type === 'job_report' && env.report && env.report.job_id) {
        const rep = env.report;
        recordJob({
          job_id: String(rep.job_id),
          user_id: ag.user?.id || '',
          agent_id: ag.id,
          printer_alias: String(rep.printer_alias || ''),
          source: String(rep.source || rep.channel || 'lan'),
          client_ip: String(rep.client_ip || ''),
          channel: String(rep.channel || 'lan'),
          status: String(rep.status || 'printed'),
          detail: String(rep.error || 'OK'),
          updated_at: Number(rep.printed_at || Math.floor(Date.now() / 1000)),
        });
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
        role: session ? session.role : '',
        email: session ? session.email : '',
        name: session ? session.name : '',
      });
      return;
    }

    // First-time Superadmin Owner setup (only works once)
    if (req.method === 'POST' && pathname === '/api/auth/setup') {
      try {
        const body = await readJSONBody(req, 16 * 1024);
        const { email } = auth.setupOwner(body.email, body.password);
        const cookie = auth.createSessionCookie({ role: 'owner', email, name: 'Superadmin' }, isHTTPSRequest(req));
        sendJSON(res, 201, { status: 'configured', role: 'owner', email, name: 'Superadmin' }, { 'Set-Cookie': cookie });
      } catch (err) {
        const code = err.message.includes('ya está configurad') ? 409 : 400;
        sendJSON(res, code, { error: err.message });
      }
      return;
    }

    // Login for BOTH Superadmin (owner) and Clients (user)
    if (req.method === 'POST' && pathname === '/api/auth/login') {
      try {
        const body = await readJSONBody(req, 16 * 1024);
        const ownerRes = auth.verifyLogin(body.email, body.password);
        if (ownerRes) {
          const cookie = auth.createSessionCookie({ role: 'owner', email: ownerRes.email, name: 'Superadmin' }, isHTTPSRequest(req));
          sendJSON(res, 200, { status: 'ok', role: 'owner', email: ownerRes.email, name: 'Superadmin' }, { 'Set-Cookie': cookie });
          return;
        }
        const userRes = users.verifyUserLogin(body.email, body.password);
        if (userRes) {
          const cookie = auth.createSessionCookie({ role: 'user', uid: userRes.id, email: userRes.email, name: userRes.name }, isHTTPSRequest(req));
          sendJSON(res, 200, { status: 'ok', role: 'user', email: userRes.email, name: userRes.name }, { 'Set-Cookie': cookie });
          return;
        }
        sendJSON(res, 401, { error: 'correo o contraseña incorrectos' });
      } catch (err) {
        sendJSON(res, 403, { error: err.message });
      }
      return;
    }

    // Superadmin logout
    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      sendJSON(res, 200, { status: 'logged_out' }, { 'Set-Cookie': auth.clearSessionCookie() });
      return;
    }

    // Universal AdePrint JS SDK (LAN-first always; Cloud fallback only if LAN unreachable & relay configured)
    if (req.method === 'GET' && (pathname === '/sdk.js' || pathname === '/pos-sdk.js')) {
      const origin = `${isHTTPSRequest(req) ? 'https' : 'http'}://${req.headers.host || 'localhost'}`;
      const sdk = `// AdePrint SDK v6.0 — Prioridad LAN siempre, fallback Nube automático solo si aplica
(function (w) {
  let cfg = { lanUrl: '', relayUrl: '', agentId: '', stationId: '' };
  w.AdePrint = {
    init(options = {}) {
      cfg = { ...cfg, ...options };
      if (!cfg.relayUrl && options.cloud !== false) cfg.relayUrl = '${origin}';
    },
    async print({ printer = '', printer_alias = '', url = '', payload = '', format = '', copies = 1, cut } = {}) {
      const alias = printer || printer_alias;
      const body = JSON.stringify({
        agent_id: cfg.agentId || undefined,
        printer_alias: alias,
        url: url || undefined,
        payload: payload || undefined,
        format: format || undefined,
        copies,
        ...(typeof cut === 'boolean' ? { cut } : {}),
      });
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.stationId) headers['X-Station-ID'] = cfg.stationId;
      const devId = w.localStorage ? localStorage.getItem('adeprint_device_id') : '';
      if (devId) headers['X-Device-ID'] = devId;

      const post = async (base, ms, isLocal) => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), ms);
        try {
          const o = { method: 'POST', headers, body, signal: ctrl.signal };
          if (isLocal) o.targetAddressSpace = 'local';
          const r = await fetch(base.replace(/\\/$/, '') + '/print', o);
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
          return data;
        } finally { clearTimeout(t); }
      };

      // 1. Misma PC (2 ms, sin internet)
      try { return await post('http://127.0.0.1:7777', 700, true); } catch {}

      // 2. Red LAN directa (Prioridad principal)
      if (cfg.lanUrl) {
        try { return await post(cfg.lanUrl, 1500, true); } catch {}
      }

      // 3. Fallback Nube (solo si el plan/relay está configurado)
      if (!cfg.relayUrl) {
        throw new Error('AdePrint no accesible en red local y sin servidor nube configurado');
      }
      return await post(cfg.relayUrl, 20000, false);
    },
  };
})(window);
`;
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(sdk);
      return;
    }

    // Remote 4G/Cloud client test page (enforces same 1-to-1 device binding via agent WS)
    if (req.method === 'GET' && pathname === '/client') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(REMOTE_CLIENT_HTML);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/remote/ping') {
      let body = {};
      try {
        body = await readJSONBody(req, 16 * 1024);
      } catch {
        sendJSON(res, 400, { error: 'invalid json' });
        return;
      }
      const stationID = String(body.station_id || req.headers['x-station-id'] || '').trim();
      const deviceID = String(body.device_id || req.headers['x-device-id'] || '').trim();
      if (!stationID || !deviceID) {
        sendJSON(res, 400, { error: 'station_id y device_id son obligatorios' });
        return;
      }
      try {
        const ag = resolveTargetAgent(body.agent_id || req.headers['x-agent-id']);
        const ver = await verifyStationOverWS(ag, {
          station_id: stationID,
          device_id: deviceID,
          user_agent: req.headers['user-agent'] || '',
          client_ip: extractClientIP(req),
        });
        if (!ver.ok) {
          sendJSON(res, 403, { error: ver.error || 'dispositivo no autorizado' });
          return;
        }
        sendJSON(res, 200, {
          status: 'connected',
          agent_id: ag.id,
          station_id: stationID,
          station_name: ver.station_name,
          device_model: ver.device_model,
          client_ip: extractClientIP(req),
        });
      } catch (err) {
        sendJSON(res, err.statusCode || 503, { error: err.message });
      }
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

    // Protected live dashboard state (scoped to Superadmin OR isolated Client)
    if (req.method === 'GET' && pathname === '/api/live') {
      const session = auth.verifyRequest(req);
      if (!session) {
        sendJSON(res, 401, { error: 'iniciá sesión' });
        return;
      }
      const isOwner = session.role === 'owner';
      const mem = process.memoryUsage();
      const visibleAgents = onlineAgents().filter((ag) => isOwner || (ag.user && ag.user.id === session.uid));
      const liveList = visibleAgents.map((ag) => ({
        agent_id: ag.id,
        user_name: ag.user?.name || '',
        user_email: ag.user?.email || '',
        max_devices: ag.user?.max_devices || 0,
        lan_ip: ag.lanIP,
        lan_url: ag.lanIP ? `http://${ag.lanIP}:${ag.lanPort}` : '',
        printers: ag.printers,
        sending_count: ag.pending.size,
        queued_count: ag.waitQueue.length,
        connected_at: ag.connectedAt,
      }));
      const visibleJobs = isOwner ? recentJobs : recentJobs.filter((j) => j.user_id === session.uid);
      const stats = buildHourlyStats(visibleJobs);
      const totalSending = liveList.reduce((acc, a) => acc + a.sending_count, 0);
      const totalQueued = liveList.reduce((acc, a) => acc + a.queued_count, 0);

      sendJSON(res, 200, {
        role: session.role,
        owner_email: session.email,
        user_name: session.name || '',
        me: isOwner ? null : users.getUserById(session.uid),
        agents_online: liveList.length,
        agents: liveList,
        users: isOwner ? users.listUsers() : [],
        sending_count: totalSending,
        queued_count: totalQueued,
        recent_jobs: visibleJobs.slice(0, 60),
        stats,
        rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        uptime_s: Math.floor(process.uptime()),
      });
      return;
    }

    // Protected Superadmin-only User & Token Management
    if (req.method === 'GET' && pathname === '/api/users') {
      const session = auth.verifyRequest(req);
      if (!session || session.role !== 'owner') {
        sendJSON(res, session ? 403 : 401, { error: 'solo superadmin' });
        return;
      }
      sendJSON(res, 200, { users: users.listUsers() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/users') {
      const session = auth.verifyRequest(req);
      if (!session || session.role !== 'owner') {
        sendJSON(res, session ? 403 : 401, { error: 'solo superadmin' });
        return;
      }
      try {
        const body = await readJSONBody(req, 32 * 1024);
        const created = users.createUser(body);
        sendJSON(res, 201, created);
      } catch (err) {
        sendJSON(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname.startsWith('/api/users/')) {
      const session = auth.verifyRequest(req);
      if (!session || session.role !== 'owner') {
        sendJSON(res, session ? 403 : 401, { error: 'solo superadmin' });
        return;
      }
      const parts = pathname.split('/').filter(Boolean); // ['api', 'users', '<id>', '<action?>']
      const userId = parts[2];
      const action = parts[3] || '';

      const disconnectUserAgents = (uid) => {
        for (const ag of agents.values()) {
          if (ag.user && ag.user.id === uid) {
            teardownAgent(ag);
          }
        }
      };

      try {
        if (req.method === 'POST' && action === 'toggle') {
          const body = await readJSONBody(req, 8 * 1024);
          const updated = users.toggleUser(userId, body.active);
          if (!updated.active) disconnectUserAgents(userId);
          sendJSON(res, 200, updated);
          return;
        }
        if (req.method === 'POST' && action === 'regenerate-token') {
          const updated = users.regenerateToken(userId);
          disconnectUserAgents(userId);
          sendJSON(res, 200, updated);
          return;
        }
        if (req.method === 'DELETE' && !action) {
          users.deleteUser(userId);
          disconnectUserAgents(userId);
          sendJSON(res, 200, { deleted: userId });
          return;
        }
      } catch (err) {
        sendJSON(res, 404, { error: err.message });
        return;
      }
    }

    // Protected quick test print (Owner: any agent | Client: only their own agents)
    if (req.method === 'POST' && pathname === '/api/test-print') {
      const session = auth.verifyRequest(req);
      if (!session) {
        sendJSON(res, 401, { error: 'iniciá sesión' });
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
        if (session.role !== 'owner' && (!ag.user || ag.user.id !== session.uid)) {
          sendJSON(res, 403, { error: 'este agente no pertenece a tu cuenta' });
          return;
        }
        const job = {
          job_id: randomId('test'),
          printer_alias: String(body.printer_alias || '').trim(),
          url: String(body.url || '').trim() || undefined,
          payload: body.url ? undefined : (String(body.payload || '').trim() || `==============================\n      ADEPRINT v6.0 CLOUD\n==============================\nAgente: ${ag.id}\nFecha:  ${new Date().toISOString()}\nEstado: OK\n==============================\n`),
          format: body.url || body.payload ? undefined : 'escpos_text',
          cut: true,
          source: session.role === 'owner' ? 'panel' : (session.name || session.email),
          client_ip: extractClientIP(req),
        };
        const ack = await dispatchPrint(ag, job, { panel_test: true, client_ip: extractClientIP(req) });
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

    if (req.method === 'GET' && pathname === '/print') {
      sendJSON(res, 405, {
        error: 'Usá POST /print con Content-Type: application/json',
        example: {
          agent_id: 'ag_xxxxxxxx',
          device_id: 'tablet-01',
          payload: 'Hola AdePrint',
        },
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

      const stationID = String(req.headers['x-station-id'] || body.station_id || '').trim();
      const deviceID = String(req.headers['x-device-id'] || body.device_id || '').trim();
      if (!deviceID) {
        sendJSON(res, 403, { error: 'device_id es obligatorio para identificar el equipo' });
        return;
      }

      let ag;
      try {
        ag = resolveTargetAgent(body.agent_id || req.headers['x-agent-id']);
      } catch (err) {
        sendJSON(res, err.statusCode || 503, { error: err.message });
        return;
      }

      const clientIP = extractClientIP(req);
      const job = {
        ...body,
        job_id: body.job_id || randomId('job'),
        printer_alias: body.printer_alias || '',
        source: body.source || clientIP || 'web',
        client_ip: body.client_ip || clientIP,
      };

      try {
        const ack = await dispatchPrint(ag, job, {
          station_id: stationID,
          device_id: deviceID,
          user_agent: req.headers['user-agent'] || '',
          client_ip: clientIP,
        });
        const isBindErr = ack.status === 'error' && /límite alcanzado|clonado|vinculado a otro|pertenece a otro|no registrado|no autorizado|obligatorio/i.test(String(ack.error || ''));
        const code = isBindErr ? 403 : (ack.status === 'error' || ack.status === 'expired' ? 422 : 200);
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
