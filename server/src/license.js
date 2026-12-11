import crypto from 'node:crypto';

export const DEFAULT_LICENSE_DAYS = 35;

// PKCS8 header for raw 32-byte Ed25519 seed (RFC 8410)
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// SPKI header for raw 32-byte Ed25519 public key (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

export class LicenseSigner {
  constructor(seedOrKeyBytes) {
    const raw = Buffer.from(seedOrKeyBytes);
    // Support both 32-byte seed and 64-byte Go ed25519.PrivateKey (first 32 bytes = seed)
    const seed = raw.length === 64 ? raw.subarray(0, 32) : raw;
    if (seed.length !== 32) {
      throw new Error(`Invalid Ed25519 private key length: ${raw.length}`);
    }
    this.privateKey = crypto.createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    const pubDer = crypto.createPublicKey(this.privateKey).export({ format: 'der', type: 'spki' });
    this.rawPublicKey = pubDer.subarray(ED25519_SPKI_PREFIX.length);
  }

  static fromBase64(b64) {
    return new LicenseSigner(Buffer.from(b64.trim(), 'base64'));
  }

  static devDefault() {
    const seed = crypto.createHash('sha256').update('adeprint-dev-default-keypair-v1').digest();
    return new LicenseSigner(seed);
  }

  static generateKeyPairBase64() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubDer = publicKey.export({ format: 'der', type: 'spki' });
    const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
    const rawPub = pubDer.subarray(ED25519_SPKI_PREFIX.length);
    const seed = privDer.subarray(ED25519_PKCS8_PREFIX.length);
    // Export 64-byte Go-compatible private key (seed + pub) and 32-byte pub
    const priv64 = Buffer.concat([seed, rawPub]);
    return {
      publicKeyBase64: rawPub.toString('base64'),
      privateKeyBase64: priv64.toString('base64'),
    };
  }

  publicKeyBase64() {
    return this.rawPublicKey.toString('base64');
  }

  signLicense({ branchId, machineId, maxDevices = 5, days = DEFAULT_LICENSE_DAYS }) {
    if (!branchId || !machineId) {
      throw new Error('branch_id and machine_id are required');
    }
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      branch_id: branchId,
      machine_id: machineId,
      max_devices: maxDevices > 0 ? maxDevices : 1,
      issued_at: now,
      valid_until: now + days * 24 * 60 * 60,
    };

    const headerB64 = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }));
    const payloadB64 = b64url(JSON.stringify(claims));
    const signingInput = `${headerB64}.${payloadB64}`;
    const sig = crypto.sign(null, Buffer.from(signingInput), this.privateKey);
    return {
      token: `${signingInput}.${b64url(sig)}`,
      claims,
    };
  }
}
