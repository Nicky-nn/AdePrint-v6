import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_COOKIE = 'adeprint_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

export class OwnerAuth {
  constructor(dataDir) {
    this.memoryOnly = dataDir === ':memory:';
    this.dataDir = this.memoryOnly ? '' : path.resolve(dataDir);
    this.ownerFile = this.memoryOnly ? '' : path.join(this.dataDir, 'owner.enc');
    this.keyFile = this.memoryOnly ? '' : path.join(this.dataDir, '.master.key');

    this.masterKey = this.#loadOrCreateMasterKey();
    this.owner = this.#loadOwner();

    // Auto-bootstrap admin account from environment variables if not persisted yet
    if (!this.owner && process.env.ADEPRINT_ADMIN_EMAIL && process.env.ADEPRINT_ADMIN_PASSWORD) {
      try {
        this.setupOwner(process.env.ADEPRINT_ADMIN_EMAIL, process.env.ADEPRINT_ADMIN_PASSWORD);
      } catch {
        // ignore invalid env vars
      }
    }
  }

  #loadOrCreateMasterKey() {
    if (process.env.ADEPRINT_MASTER_KEY) {
      return crypto.createHash('sha256').update(process.env.ADEPRINT_MASTER_KEY).digest();
    }
    if (this.memoryOnly) {
      return crypto.randomBytes(32);
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.keyFile)) {
      const hex = fs.readFileSync(this.keyFile, 'utf8').trim();
      if (hex.length === 64) {
        return Buffer.from(hex, 'hex');
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyFile, key.toString('hex'), { mode: 0o600 });
    return key;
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

  #loadOwner() {
    if (this.memoryOnly || !fs.existsSync(this.ownerFile)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(this.ownerFile, 'utf8');
      return this.#decryptJSON(raw);
    } catch {
      return null;
    }
  }

  #saveOwner(record) {
    this.owner = record;
    if (this.memoryOnly) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.ownerFile}.tmp`;
    fs.writeFileSync(tmp, this.#encryptJSON(record), { mode: 0o600 });
    fs.renameSync(tmp, this.ownerFile);
  }

  isConfigured() {
    return Boolean(this.owner && this.owner.email && this.owner.password_hash);
  }

  setupOwner(email, password) {
    if (this.isConfigured()) {
      throw new Error('la cuenta de administración ya está configurada');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '');
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('ingresá un correo válido');
    }
    if (cleanPass.length < 6) {
      throw new Error('la contraseña debe tener al menos 6 caracteres');
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(cleanPass, salt, 64).toString('hex');
    const sessionSecret = crypto.randomBytes(32).toString('hex');

    this.#saveOwner({
      email: cleanEmail,
      password_salt: salt,
      password_hash: hash,
      session_secret: sessionSecret,
      created_at: Math.floor(Date.now() / 1000),
    });

    return { email: cleanEmail, cookie: this.createSessionCookie(cleanEmail) };
  }

  verifyLogin(email, password) {
    if (!this.isConfigured()) {
      throw new Error('primero completá la configuración inicial');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '');

    const emailMatch = cleanEmail === this.owner.email;
    const derived = crypto.scryptSync(cleanPass, this.owner.password_salt, 64);
    const expected = Buffer.from(this.owner.password_hash, 'hex');
    const passMatch = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);

    if (!emailMatch || !passMatch) {
      return null;
    }
    return { email: this.owner.email, cookie: this.createSessionCookie(this.owner.email) };
  }

  createSessionCookie(subject, isSecure = false) {
    const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
    const data = typeof subject === 'string'
      ? { role: 'owner', email: subject, exp }
      : { role: subject.role || 'owner', uid: subject.uid || '', email: subject.email, name: subject.name || '', exp };
    const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.owner.session_secret)
      .update(payload)
      .digest('base64url');
    const token = `${payload}.${sig}`;
    const flags = [
      `${SESSION_COOKIE}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${SESSION_TTL_SEC}`,
    ];
    if (isSecure) flags.push('Secure');
    return flags.join('; ');
  }

  clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  verifyRequest(req) {
    if (!this.isConfigured()) return null;
    const rawCookie = req.headers.cookie || '';
    const cookies = Object.fromEntries(
      rawCookie
        .split(';')
        .map((part) => part.trim().split('='))
        .filter(([k]) => Boolean(k))
        .map(([k, ...v]) => [k, v.join('=')])
    );
    const token = cookies[SESSION_COOKIE];
    if (!token || !token.includes('.')) return null;

    const [payload, sig] = token.split('.');
    const expectedSig = crypto
      .createHmac('sha256', this.owner.session_secret)
      .update(payload)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
      if (parsed.role === 'user') {
        if (!parsed.uid || !parsed.email) return null;
        return { role: 'user', uid: parsed.uid, email: parsed.email, name: parsed.name || '' };
      }
      if (parsed.email !== this.owner.email) return null;
      return { role: 'owner', uid: 'owner', email: parsed.email, name: 'Superadmin' };
    } catch {
      return null;
    }
  }
}
