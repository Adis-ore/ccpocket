import { createHmac, randomBytes } from 'node:crypto';

export interface ServerConfig {
  port: number;
  host: string;
  origin: string;
  rpId: string;
  sessionSecret: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  databasePath: string;
  webDist?: string;
  maxAgentsPerUser: number;
  maxPhonesPerUser: number;
  logLevel: string;
  /** Multiplies every per-route rate limit; only tests raise it. */
  rateLimitScale: number;
  /**
   * Which proxies may tell us the client's address (X-Forwarded-For), as Fastify's trustProxy: "loopback" (default:
   * Tailscale Serve or a proxy on this machine), "uniquelocal" (a proxy in a Docker network), or addresses / CIDRs.
   * Addresses a client put in the header itself are ignored, so per-address limits cannot be dodged.
   */
  trustProxy: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 8787);
  const origin = env.ORIGIN ?? `http://localhost:${port}`;
  const secret = env.SESSION_SECRET;
  if (!secret && origin.startsWith('https://')) {
    throw new Error('SESSION_SECRET is required when ORIGIN is https');
  }
  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    origin,
    rpId: env.RP_ID ?? new URL(origin).hostname,
    sessionSecret: secret ?? randomBytes(32).toString('hex'),
    vapidPublicKey: env.VAPID_PUBLIC_KEY || undefined,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || undefined,
    databasePath: env.DATABASE_PATH ?? './ccpocket.sqlite',
    webDist: env.WEB_DIST,
    maxAgentsPerUser: Number(env.MAX_AGENTS ?? 5),
    maxPhonesPerUser: Number(env.MAX_PHONES ?? 10),
    logLevel: env.LOG_LEVEL ?? 'info',
    rateLimitScale: Number(env.RATE_LIMIT_SCALE ?? 1),
    trustProxy: env.TRUST_PROXY || 'loopback',
  };
}

/** HMAC so a stolen database alone cannot be used to log in. */
export function hashToken(secret: string, token: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}
