# AdePrint — Motor de Impresión Híbrido (Go Agent + Node.js/Fastify Relay)

Monorepo híbrido Local-First + Nube para restaurantes y POS web multi-sucursal:

- **`/server` (Node.js + Fastify + `@fastify/websocket` + `better-sqlite3`):** Relay central en la nube bajo una sola URL (`print.tudominio.com` vía un único `cloudflared`), con Consola Admin web integrada (`GET /`), túneles WebSocket con Ping/Pong y control anti-OOM (`maxBufferedBytes` + `maxInflightPerBranch`), y firma de licencias offline Ed25519 (35 días).
- **`/agent` (Go `CGO_ENABLED=0` + `modernc.org/sqlite`):** Binario único instalado **solo en la PC Padre** por sucursal. Colas FIFO independientes por impresora, deduplicación por `job_id`, rechazo por `expires_at`, ESC/POS TCP `:9100` con `DLE EOT`, USB raw, IPP `:631`, `SumatraPDF`/`lp`, GUI local embebida en `:7777` (`panel.tudominio.com:7777` en modo `--app`) y headers CORS/PNA (`Access-Control-Allow-Private-Network: true`).

## Inicio Rápido

### 1. Instalar dependencias y arrancar el Servidor Relay (Node.js + Fastify, instalado con Bun)
```bash
cd server
bun install
node src/index.js --seed-demo
```
Abre la Consola Admin del servidor en `http://127.0.0.1:8080` (Admin Secret por defecto: `dev-admin-secret`).

Para generar llaves Ed25519 de producción:
```bash
cd server
node src/index.js --keygen
```

### 2. Arrancar el Agente Local (PC Padre en Go)
```bash
cd agent
ADEPRINT_RELAY_URL=http://127.0.0.1:8080 go run ./cmd/adeprint-agent
```
Abre el Panel Local en `http://127.0.0.1:7777` (API Key demo: `ap_demo_1234567890`).

## Instalación como Servicio
- **Windows:** [adeprint-agent.iss](agent/packaging/windows/adeprint-agent.iss) (Inno Setup: instala en `Program Files`, agrega `127.0.0.1 panel.tudominio.com` al `hosts`, registra servicio `AdePrintAgent` y crea acceso directo `msedge.exe --app=http://panel.tudominio.com:7777`).
- **macOS:** Fórmula Homebrew Tap en [.goreleaser.yaml](.goreleaser.yaml) con `brew services start adeprint-agent`.
# AdePrint-v6
