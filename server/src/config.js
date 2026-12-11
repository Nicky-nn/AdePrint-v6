import path from 'node:path';

export function loadConfig() {
  return {
    port: Number(process.env.ADEPRINT_SERVER_PORT || 8080),
    host: process.env.ADEPRINT_SERVER_HOST || '0.0.0.0',
    dbPath: path.resolve(process.env.ADEPRINT_SERVER_DB || './data/relay.db'),
    openAccess: process.env.ADEPRINT_OPEN_ACCESS !== 'false',
    ed25519PrivKey: process.env.ADEPRINT_ED25519_PRIVKEY || '',
    adminSecret: process.env.ADEPRINT_ADMIN_SECRET || 'dev-admin-secret',
    pingIntervalMs: Number(process.env.ADEPRINT_PING_INTERVAL_MS || 25000),
    pongTimeoutMs: Number(process.env.ADEPRINT_PONG_TIMEOUT_MS || 55000),
    printTimeoutMs: Number(process.env.ADEPRINT_PRINT_TIMEOUT_MS || 25000),
    maxPayloadBytes: Number(process.env.ADEPRINT_MAX_PAYLOAD_BYTES || 25 * 1024 * 1024), // 25 MB (supports base64 PDFs/images)
    maxBufferedBytes: Number(process.env.ADEPRINT_MAX_BUFFERED_BYTES || 32 * 1024 * 1024),
    maxInflightPerBranch: Number(process.env.ADEPRINT_MAX_INFLIGHT_BRANCH || 50),
  };
}
