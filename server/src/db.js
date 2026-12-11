import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class MaxDevicesReachedError extends Error {
  constructor() {
    super('max devices limit reached for branch');
    this.name = 'MaxDevicesReachedError';
  }
}

export class NotFoundError extends Error {
  constructor(msg = 'record not found') {
    super(msg);
    this.name = 'NotFoundError';
  }
}

export class RelayStore {
  constructor(dbPath) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;
    `);

    this.#applySchema();
    this.#prepareStatements();
  }

  #applySchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS branches (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        api_key TEXT NOT NULL UNIQUE,
        license_status TEXT NOT NULL DEFAULT 'active',
        max_devices INTEGER NOT NULL DEFAULT 5,
        license_valid_until INTEGER NOT NULL DEFAULT 0,
        machine_id TEXT NOT NULL DEFAULT '',
        lan_ip TEXT NOT NULL DEFAULT '',
        lan_port INTEGER NOT NULL DEFAULT 7777,
        online INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        name TEXT NOT NULL,
        device_token TEXT NOT NULL UNIQUE,
        device_type TEXT NOT NULL DEFAULT 'pos',
        last_seen_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_devices_branch_id ON devices(branch_id);

      CREATE TABLE IF NOT EXISTS printers (
        branch_id TEXT NOT NULL,
        alias TEXT NOT NULL,
        driver_type TEXT NOT NULL DEFAULT 'escpos_tcp',
        status TEXT NOT NULL DEFAULT 'offline',
        detail TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (branch_id, alias),
        FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE
      );
    `);
  }

  #prepareStatements() {
    this.stmts = {
      upsertBranch: this.db.prepare(`
        INSERT INTO branches (id, name, api_key, license_status, max_devices, license_valid_until, machine_id, lan_ip, lan_port, online, last_seen_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          api_key = excluded.api_key,
          license_status = excluded.license_status,
          max_devices = excluded.max_devices,
          updated_at = excluded.updated_at
      `),
      getBranchById: this.db.prepare('SELECT * FROM branches WHERE id = ?'),
      getBranchByApiKey: this.db.prepare('SELECT * FROM branches WHERE api_key = ?'),
      listBranches: this.db.prepare('SELECT * FROM branches ORDER BY created_at ASC'),
      setPresence: this.db.prepare('UPDATE branches SET online = ?, last_seen_at = ?, updated_at = ? WHERE id = ?'),
      updateLanInfo: this.db.prepare('UPDATE branches SET lan_ip = ?, lan_port = ?, updated_at = ? WHERE id = ?'),
      updateLicense: this.db.prepare(`
        UPDATE branches SET machine_id = ?, license_valid_until = ?, license_status = 'active', updated_at = ? WHERE id = ?
      `),
      setLicenseStatus: this.db.prepare('UPDATE branches SET license_status = ?, updated_at = ? WHERE id = ?'),
      resetOffline: this.db.prepare('UPDATE branches SET online = 0'),

      countDevices: this.db.prepare('SELECT COUNT(*) AS cnt FROM devices WHERE branch_id = ?'),
      insertDevice: this.db.prepare(`
        INSERT INTO devices (id, branch_id, name, device_token, device_type, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getDeviceByToken: this.db.prepare('SELECT * FROM devices WHERE device_token = ?'),
      touchDevice: this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?'),
      listDevicesByBranch: this.db.prepare('SELECT * FROM devices WHERE branch_id = ? ORDER BY created_at ASC'),
      deleteDevice: this.db.prepare('DELETE FROM devices WHERE branch_id = ? AND id = ?'),

      upsertPrinter: this.db.prepare(`
        INSERT INTO printers (branch_id, alias, driver_type, status, detail, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(branch_id, alias) DO UPDATE SET
          driver_type = excluded.driver_type,
          status = excluded.status,
          detail = excluded.detail,
          updated_at = excluded.updated_at
      `),
      markPrintersOffline: this.db.prepare(`
        UPDATE printers SET status = 'offline', detail = 'branch disconnected', updated_at = ? WHERE branch_id = ?
      `),
      listPrintersByBranch: this.db.prepare('SELECT * FROM printers WHERE branch_id = ? ORDER BY alias ASC'),
    };
  }

  checkpointWal() {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  }

  close() {
    try {
      this.checkpointWal();
    } catch {
      // ignore on close
    }
    this.db.close();
  }

  upsertBranch(b) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.upsertBranch.run(
      b.id,
      b.name,
      b.api_key,
      b.license_status || 'active',
      b.max_devices > 0 ? b.max_devices : 5,
      b.license_valid_until || 0,
      b.machine_id || '',
      b.lan_ip || '',
      b.lan_port || 7777,
      b.online ? 1 : 0,
      b.last_seen_at || 0,
      b.created_at || now,
      now
    );
    return this.getBranchById(b.id);
  }

  getBranchById(id) {
    return normalizeBranch(this.stmts.getBranchById.get(id));
  }

  getBranchByApiKey(apiKey) {
    return normalizeBranch(this.stmts.getBranchByApiKey.get(apiKey));
  }

  listBranches() {
    return this.stmts.listBranches.all().map(normalizeBranch);
  }

  setBranchPresence(branchId, online) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.setPresence.run(online ? 1 : 0, now, now, branchId);
  }

  updateBranchLanInfo(branchId, lanIp, lanPort = 7777) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.updateLanInfo.run(lanIp || '', lanPort || 7777, now, branchId);
  }

  updateBranchLicense(branchId, machineId, validUntil) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.updateLicense.run(machineId, validUntil, now, branchId);
  }

  setBranchLicenseStatus(branchId, status) {
    const now = Math.floor(Date.now() / 1000);
    const info = this.stmts.setLicenseStatus.run(status, now, branchId);
    if (info.changes === 0) throw new NotFoundError('branch not found');
  }

  resetAllBranchesOffline() {
    this.stmts.resetOffline.run();
  }

  registerDevice(dev) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const branch = this.stmts.getBranchById.get(dev.branch_id);
      if (!branch) throw new NotFoundError('branch not found');
      const { cnt } = this.stmts.countDevices.get(dev.branch_id);
      if (cnt >= branch.max_devices) {
        throw new MaxDevicesReachedError();
      }
      const now = Math.floor(Date.now() / 1000);
      this.stmts.insertDevice.run(
        dev.id,
        dev.branch_id,
        dev.name,
        dev.device_token,
        dev.device_type || 'pos',
        now,
        now
      );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getDeviceByToken(dev.device_token);
  }

  getDeviceByToken(token) {
    return this.stmts.getDeviceByToken.get(token) || null;
  }

  touchDevice(deviceId) {
    this.stmts.touchDevice.run(Math.floor(Date.now() / 1000), deviceId);
  }

  listDevicesByBranch(branchId) {
    return this.stmts.listDevicesByBranch.all(branchId);
  }

  deleteDevice(branchId, deviceId) {
    const info = this.stmts.deleteDevice.run(branchId, deviceId);
    if (info.changes === 0) throw new NotFoundError('device not found');
  }

  upsertPrinterStatus(branchId, p) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.upsertPrinter.run(
      branchId,
      p.alias,
      p.driver_type || 'escpos_tcp',
      p.status || 'offline',
      p.detail || '',
      now
    );
  }

  markBranchPrintersOffline(branchId) {
    const now = Math.floor(Date.now() / 1000);
    this.stmts.markPrintersOffline.run(now, branchId);
  }

  listPrintersByBranch(branchId) {
    return this.stmts.listPrintersByBranch.all(branchId);
  }
}

function normalizeBranch(row) {
  if (!row) return null;
  return { ...row, online: row.online === 1 };
}
