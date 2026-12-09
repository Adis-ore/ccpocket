// Product name lives in one place: ccpocket.config.json at the repo root (bundled at build time).
import brand from '../../../ccpocket.config.json' with { type: 'json' };
export const BRAND = brand;
export const DEFAULT_RELAY = process.env.CCPOCKET_RELAY ?? 'http://localhost:8787';
