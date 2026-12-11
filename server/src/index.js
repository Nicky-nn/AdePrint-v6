import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { loadConfig } from './config.js';
import { RelayStore } from './db.js';
import { RelayHub } from './hub.js';
import { LicenseSigner } from './license.js';
import { registerRoutes } from './routes.js';

export async function createApp(customConfig = {}) {
  const config = { ...loadConfig(), ...customConfig };
  const store = new RelayStore(config.dbPath);
  store.resetAllBranchesOffline();

  if (config.openAccess && !store.getBranchById('default')) {
    store.upsertBranch({
      id: 'default',
      name: 'Default (Acceso Libre)',
      api_key: 'open_default_key',
      max_devices: 100,
    });
  }

  const signer = config.ed25519PrivKey
    ? LicenseSigner.fromBase64(config.ed25519PrivKey)
    : LicenseSigner.devDefault();

  const hub = new RelayHub(store, {
    pingIntervalMs: config.pingIntervalMs,
    pongTimeoutMs: config.pongTimeoutMs,
    maxBufferedBytes: config.maxBufferedBytes,
    maxInflightPerBranch: config.maxInflightPerBranch,
  });

  const fastify = Fastify({
    logger: config.logger ?? false,
    trustProxy: true,
    bodyLimit: config.maxPayloadBytes,
  });

  await fastify.register(websocket, {
    options: {
      maxPayload: config.maxPayloadBytes,
    },
  });

  registerRoutes(fastify, { store, hub, signer, config });

  // Periodic WAL truncation to keep disk usage flat in 24/7 operation
  const walTimer = setInterval(() => {
    try {
      store.checkpointWal();
    } catch {
      // ignore if busy
    }
  }, 10 * 60 * 1000);
  walTimer.unref?.();

  fastify.addHook('onClose', async () => {
    clearInterval(walTimer);
    hub.close();
    store.close();
  });

  return { fastify, store, hub, signer, config };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--keygen')) {
    const kp = LicenseSigner.generateKeyPairBase64();
    console.log(`ADEPRINT_ED25519_PUBKEY=${kp.publicKeyBase64}`);
    console.log(`ADEPRINT_ED25519_PRIVKEY=${kp.privateKeyBase64}`);
    return;
  }

  const config = loadConfig();
  if (!config.ed25519PrivKey) {
    console.warn('WARNING: ADEPRINT_ED25519_PRIVKEY not set; using dev-only deterministic keypair');
  }

  const { fastify, store } = await createApp({ ...config, logger: true });

  if (args.has('--seed-demo')) {
    store.upsertBranch({
      id: 'demo-branch',
      name: 'Sucursal Demo',
      api_key: 'ap_demo_1234567890',
      max_devices: 5,
    });
  }

  const shutdown = async () => {
    await fastify.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await fastify.listen({ port: config.port, host: config.host });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
