import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class UserStore {
  constructor(dataDir, masterKey) {
    this.memoryOnly = dataDir === ':memory:';
    this.dataDir = this.memoryOnly ? '' : path.resolve(dataDir);
    this.usersFile = this.memoryOnly ? '' : path.join(this.dataDir, 'users.enc');
    this.masterKey = masterKey;
    this.tokenSecret = crypto.createHmac('sha256', masterKey).update('adeprint-token-v1').digest();
    this.users = this.#load();
  }

  #encryptJSON(obj) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
    const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return JSON.stringify({
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    });
  }

  #decryptJSON(raw) {
    const parsed = JSON.parse(raw);
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const data = Buffer.from(parsed.data, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  }

  #load() {
    if (this.memoryOnly || !fs.existsSync(this.usersFile)) {
      return [];
    }
    try {
      const parsed = this.#decryptJSON(fs.readFileSync(this.usersFile, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  #save() {
    if (this.memoryOnly) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.usersFile}.tmp`;
    fs.writeFileSync(tmp, this.#encryptJSON(this.users), { mode: 0o600 });
    fs.renameSync(tmp, this.usersFile);
  }

  #signToken(user) {
    const claims = {
      uid: user.id,
      email: user.email,
      max_devices: user.max_devices,
      max_printers: user.max_printers,
      exp: user.expires_at || 0,
      iat: Math.floor(Date.now() / 1000),
      jti: crypto.randomBytes(4).toString('hex'),
    };
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.tokenSecret)
      .update(payload)
      .digest('base64url');
    return `adp.${payload}.${sig}`;
  }

  verifyToken(rawToken) {
    const token = String(rawToken || '').trim();
    if (!token.startsWith('adp.')) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [, payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.tokenSecret)
      .update(payload)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    let claims;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }

    const user = this.users.find((u) => u.id === claims.uid);
    if (!user || !user.active) return null;
    if (user.token !== token) return null; // revoked or regenerated
    const now = Math.floor(Date.now() / 1000);
    if (claims.exp && claims.exp > 0 && now > claims.exp) return null;

    return { user: sanitizeUser(user), claims };
  }

  listUsers() {
    return this.users.map(sanitizeUser);
  }

  createUser({ name, email, password, max_devices, max_printers, valid_days }) {
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '');

    if (!cleanName) throw new Error('el nombre es obligatorio');
    if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('ingresá un correo válido');
    if (cleanPass.length < 6) throw new Error('la contraseña debe tener al menos 6 caracteres');
    if (this.users.some((u) => u.email === cleanEmail)) {
      throw new Error('ya existe un usuario con ese correo');
    }

    const maxDev = Math.max(1, Number(max_devices) || 2);
    const maxPrn = Math.max(1, Number(max_printers) || 5);
    const days = Number(valid_days) || 0;
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = days > 0 ? now + days * 86400 : 0;

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(cleanPass, salt, 64).toString('hex');

    const user = {
      id: `usr_${crypto.randomBytes(5).toString('hex')}`,
      name: cleanName,
      email: cleanEmail,
      password_salt: salt,
      password_hash: hash,
      max_devices: maxDev,
      max_printers: maxPrn,
      expires_at: expiresAt,
      active: true,
      token: '',
      created_at: now,
    };
    user.token = this.#signToken(user);

    this.users.push(user);
    this.#save();
    return sanitizeUser(user);
  }

  toggleUser(id, active) {
    const user = this.users.find((u) => u.id === id);
    if (!user) throw new Error('usuario no encontrado');
    user.active = Boolean(active);
    this.#save();
    return sanitizeUser(user);
  }

  regenerateToken(id) {
    const user = this.users.find((u) => u.id === id);
    if (!user) throw new Error('usuario no encontrado');
    user.token = this.#signToken(user);
    this.#save();
    return sanitizeUser(user);
  }

  deleteUser(id) {
    const idx = this.users.findIndex((u) => u.id === id);
    if (idx < 0) throw new Error('usuario no encontrado');
    this.users.splice(idx, 1);
    this.#save();
  }

  getUserById(id) {
    const u = this.users.find((x) => x.id === id);
    return u ? sanitizeUser(u) : null;
  }

  verifyUserLogin(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '');
    const user = this.users.find((u) => u.email === cleanEmail);
    if (!user) return null;

    const derived = crypto.scryptSync(cleanPass, user.password_salt, 64);
    const expected = Buffer.from(user.password_hash, 'hex');
    if (derived.length !== expected.length || !crypto.timingSafeEqual(derived, expected)) {
      return null;
    }
    if (!user.active) {
      throw new Error('tu cuenta está suspendida');
    }
    const now = Math.floor(Date.now() / 1000);
    if (user.expires_at && user.expires_at > 0 && now > user.expires_at) {
      throw new Error('tu cuenta venció');
    }
    return sanitizeUser(user);
  }
}

function sanitizeUser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    max_devices: u.max_devices,
    max_printers: u.max_printers,
    expires_at: u.expires_at || 0,
    active: u.active,
    token: u.token,
    created_at: u.created_at,
  };
}
