import crypto from 'node:crypto';

export class BranchOfflineError extends Error {
  constructor() {
    super('branch master agent is offline');
    this.name = 'BranchOfflineError';
  }
}

export class BackpressureError extends Error {
  constructor(msg = 'branch socket buffer or inflight limit exceeded') {
    super(msg);
    this.name = 'BackpressureError';
  }
}

export class RelayTimeoutError extends Error {
  constructor() {
    super('timed out waiting for print ack from branch');
    this.name = 'RelayTimeoutError';
  }
}

export class RelayHub {
  constructor(store, opts = {}) {
    this.store = store;
    this.pingIntervalMs = opts.pingIntervalMs || 25000;
    this.pongTimeoutMs = opts.pongTimeoutMs || 55000;
    this.maxBufferedBytes = opts.maxBufferedBytes || 4 * 1024 * 1024;
    this.maxInflightPerBranch = opts.maxInflightPerBranch || 50;

    // Map<branchId, { socket, pending: Map<reqId, {resolve, timer}>, lastPongAt }>
    this.clients = new Map();

    this.heartbeatTimer = setInterval(() => this.#sweepConnections(), this.pingIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  close() {
    clearInterval(this.heartbeatTimer);
    for (const [branchId, client] of this.clients.entries()) {
      this.#teardownClient(branchId, client);
    }
  }

  onlineCount() {
    return this.clients.size;
  }

  isOnline(branchId) {
    const c = this.clients.get(branchId);
    return Boolean(c && c.socket.readyState === 1);
  }

  registerConnection(branch, socket) {
    const existing = this.clients.get(branch.id);
    if (existing) {
      this.#teardownClient(branch.id, existing);
    }

    const client = {
      branchId: branch.id,
      socket,
      pending: new Map(),
      lastPongAt: Date.now(),
    };
    this.clients.set(branch.id, client);
    this.store.setBranchPresence(branch.id, true);

    socket.on('pong', () => {
      client.lastPongAt = Date.now();
      this.store.setBranchPresence(branch.id, true);
    });

    socket.on('message', (rawBuf) => {
      this.#handleMessage(branch.id, client, rawBuf);
    });

    socket.on('close', () => {
      if (this.clients.get(branch.id) === client) {
        this.#teardownClient(branch.id, client);
      }
    });

    socket.on('error', () => {
      if (this.clients.get(branch.id) === client) {
        this.#teardownClient(branch.id, client);
      }
    });
  }

  #handleMessage(branchId, client, rawBuf) {
    let env;
    try {
      env = JSON.parse(rawBuf.toString('utf8'));
    } catch {
      return;
    }

    if (env.type === 'print_ack' && env.request_id) {
      const entry = client.pending.get(env.request_id);
      if (entry) {
        clearTimeout(entry.timer);
        client.pending.delete(env.request_id);
        entry.resolve({
          request_id: env.request_id,
          job_id: env.job_id || '',
          status: env.status || 'error',
          error: env.error || '',
        });
      }
      return;
    }

    if (env.type === 'printer_status' && Array.isArray(env.printers)) {
      for (const p of env.printers) {
        if (p && p.alias) {
          this.store.upsertPrinterStatus(branchId, p);
        }
      }
      return;
    }

    if (env.type === 'lan_info' && env.lan_ip) {
      this.store.updateBranchLanInfo(branchId, String(env.lan_ip), Number(env.lan_port || 7777));
    }
  }

  async dispatchPrint(branchId, job, timeoutMs = 15000) {
    const client = this.clients.get(branchId);
    if (!client || client.socket.readyState !== 1) {
      throw new BranchOfflineError();
    }

    // Hardware protection against slow-consumer memory overflow (OOM)
    if (client.pending.size >= this.maxInflightPerBranch) {
      throw new BackpressureError('too many inflight jobs for branch');
    }
    if (client.socket.bufferedAmount > this.maxBufferedBytes) {
      throw new BackpressureError('branch websocket send buffer saturated');
    }

    const requestId = `req_${crypto.randomBytes(10).toString('hex')}`;
    const frame = JSON.stringify({
      type: 'print_job',
      request_id: requestId,
      job,
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.pending.delete(requestId);
        reject(new RelayTimeoutError());
      }, timeoutMs);

      client.pending.set(requestId, { resolve, reject, timer });

      try {
        client.socket.send(frame, (err) => {
          if (err) {
            clearTimeout(timer);
            client.pending.delete(requestId);
            reject(new BranchOfflineError());
          }
        });
      } catch {
        clearTimeout(timer);
        client.pending.delete(requestId);
        reject(new BranchOfflineError());
      }
    });
  }

  #sweepConnections() {
    const now = Date.now();
    for (const [branchId, client] of this.clients.entries()) {
      if (now - client.lastPongAt > this.pongTimeoutMs) {
        this.#teardownClient(branchId, client);
        continue;
      }
      if (client.socket.readyState === 1) {
        try {
          client.socket.ping();
        } catch {
          this.#teardownClient(branchId, client);
        }
      } else {
        this.#teardownClient(branchId, client);
      }
    }
  }

  #teardownClient(branchId, client) {
    if (this.clients.get(branchId) === client) {
      this.clients.delete(branchId);
      this.store.setBranchPresence(branchId, false);
      this.store.markBranchPrintersOffline(branchId);
    }

    for (const [reqId, entry] of client.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new BranchOfflineError());
      client.pending.delete(reqId);
    }

    try {
      client.socket.terminate?.();
      client.socket.close?.();
    } catch {
      // ignore
    }
  }
}
