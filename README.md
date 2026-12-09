# ccpocket

Watch and control the Claude Code sessions of the VS Code projects open on your PC from your phone.

Three parts: a background **agent** on your PC, a **relay server**, and an installable **PWA** locked with passkey (fingerprint/face) or password. Everything between agent and phone is end-to-end encrypted.

```
packages/shared      protocol schemas + crypto
packages/agent       PC background agent + CLI
packages/server      relay (Fastify, SQLite, WebAuthn, web push)
packages/web         phone PWA
packages/vscode-ext  VS Code companion extension
tools/               fake Claude, helpers
docs/                decisions, security, deploy, manual test
```

## Develop
```
npm install
npm run build
npm test
```
Rename the product in `ccpocket.config.json`.
