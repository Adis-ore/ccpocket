import { loadConfig } from './config.js';
import { createApp } from './app.js';

const cfg = loadConfig();
const app = await createApp(cfg);
await app.start();
app.fastify.log.info({ origin: cfg.origin, rpId: cfg.rpId }, 'ccpocket relay ready');
const stop = () => void app.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
