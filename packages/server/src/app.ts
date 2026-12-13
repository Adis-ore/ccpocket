import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { fingerprintCode, MAX_ENVELOPE_BYTES } from '@ccpocket/shared';
import { Db, type SessionRow } from './db.js';
import { hashToken, type ServerConfig } from './config.js';
import { Bucket, Hub, parseFrame, type Conn } from './hub.js';
import { Pusher } from './push.js';

const SESSION_COOKIE = 'ccp_sid';
const SESSION_TTL = 30 * 24 * 3600_000;
const STEP_UP_WINDOW = 60_000;
const PAIR_TTL = 5 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Wrong passwords in a row before password sign-in is switched off until `ccpocket unlock` on the PC. */
export const PASSWORD_HARD_LOCK = 10;
/** Wait after the n-th wrong password in a row: 2 s, 4 s, 8 s … at most 15 minutes. */
export const passwordDelay = (failures: number) => Math.min(15 * 60_000, 1000 * 2 ** failures);
/** Passkey sign-ins and step-ups per account, on top of the per-address limits. */
export const PASSKEY_PER_ACCOUNT = { max: 30, windowMs: 10 * 60_000 };
/** Browser features the app never uses. */
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), '
  + 'magnetometer=(), gyroscope=(), accelerometer=(), display-capture=(), browsing-topics=()';

const rand = (n = 32) => randomBytes(n).toString('base64url');
function pairCode(): string {
  const b = randomBytes(10);
  return [...b].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
}
const utf8 = (s: string) => new TextEncoder().encode(s);

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, 'invalid request');
  return r.data;
}

interface PendingPairing {
  pairingId: string; agentId: string; userId: string;
  phone: { id: string; name: string; publicKey: string };
  passkey: { id: string; publicKey: Buffer; counter: number; transports?: string[] };
  timer: NodeJS.Timeout;
}

export interface App {
  fastify: FastifyInstance; db: Db; hub: Hub;
  start(): Promise<string>; close(): Promise<void>;
}

export async function createApp(cfg: ServerConfig): Promise<App> {
  const db = new Db(cfg.databasePath);
  const hub = new Hub();
  const secure = cfg.origin.startsWith('https://');
  const fastify = Fastify({
    logger: { level: cfg.logLevel, redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 256 * 1024,
    trustProxy: cfg.trustProxy,
  });
  const pusher = new Pusher(db, cfg, fastify.log);
  const h = (t: string) => hashToken(cfg.sessionSecret, t);

  await fastify.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'], 'connect-src': ["'self'", 'ws:', 'wss:'],
        'worker-src': ["'self'"], 'manifest-src': ["'self'"], 'font-src': ["'self'"],
        'frame-ancestors': ["'none'"], 'base-uri': ["'self'"], 'object-src': ["'none'"], 'form-action': ["'self'"],
      },
    },
    strictTransportSecurity: secure,
    crossOriginEmbedderPolicy: false,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
  });
  await fastify.register(fastifyCookie);
  await fastify.register(fastifyRateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await fastify.register(fastifyWebsocket, { options: { maxPayload: MAX_ENVELOPE_BYTES } });

  // Strict CORS: no CORS headers are ever emitted; cross-origin browser requests are refused. Browsers send Origin and
  // Sec-Fetch-Site; the agent (not a browser) sends neither and signs in with its token instead.
  fastify.addHook('onRequest', async (req, reply) => {
    reply.header('permissions-policy', PERMISSIONS_POLICY);
    const api = req.url.startsWith('/api/'); const ws = req.url.startsWith('/ws/');
    if (!api && !ws) return;
    const origin = req.headers.origin;
    if (origin && origin !== cfg.origin) return reply.code(403).send({ error: 'forbidden origin' });
    const site = req.headers['sec-fetch-site'];
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if ((ws || write) && site !== undefined && site !== 'same-origin') return reply.code(403).send({ error: 'cross-site request refused' });
  });
  fastify.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    fastify.log.error({ err: err.message }, 'unhandled');
    return reply.code(500).send({ error: 'internal error' });
  });

  // ---- helpers ----
  const challenges = new Map<string, { challenge: string; expires: number; data?: Record<string, unknown> }>();
  const putChallenge = (challenge: string, data?: Record<string, unknown>) => {
    const id = rand(16);
    challenges.set(id, { challenge, expires: Date.now() + 5 * 60_000, data });
    return id;
  };
  const takeChallenge = (id: string) => {
    const c = challenges.get(id);
    challenges.delete(id);
    if (!c || c.expires < Date.now()) throw new HttpError(400, 'challenge expired');
    return c;
  };
  let closing = false;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
    db.purgePairings(now);
    db.purgeUnclaimedAgents(now - 24 * 3600_000);
  }, 60_000);
  sweep.unref();

  function sessionOf(req: FastifyRequest): (SessionRow & { hash: string }) | null {
    const tok = req.cookies[SESSION_COOKIE];
    if (!tok) return null;
    const hash = h(tok);
    const s = db.sessionByHash(hash);
    return s ? { ...s, hash } : null;
  }
  function requireSession(req: FastifyRequest) {
    const s = sessionOf(req);
    if (!s) throw new HttpError(401, 'not signed in');
    return s;
  }
  function requireStepUp(req: FastifyRequest) {
    const s = requireSession(req);
    if (Date.now() - s.last_step_up > STEP_UP_WINDOW) throw new HttpError(403, 'step-up required');
    return s;
  }
  function requireAgent(req: FastifyRequest) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const a = m ? db.agentByToken(h(m[1]!)) : undefined;
    if (!a) throw new HttpError(401, 'bad agent token');
    return a;
  }
  function startSession(reply: FastifyReply, userId: string, phoneId: string, stepUpNow: boolean) {
    const token = rand(32);
    db.createSession({ id_hash: h(token), user_id: userId, phone_id: phoneId, expires_at: Date.now() + SESSION_TTL, last_step_up: stepUpNow ? Date.now() : 0 });
    reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: SESSION_TTL / 1000 });
  }
  const limit = (max: number, timeWindow: string) => ({ config: { rateLimit: { max: max * cfg.rateLimitScale, timeWindow } } });

  // ---- sign-in events: told to the user's PCs (audit log, alerts); per-account passkey limits ----
  type SecurityNotice = { event: 'login' | 'step-up' | 'unlock-failed' | 'password-locked' | 'password-set'; phoneId?: string; method?: 'passkey' | 'password'; count?: number };
  const security = (userId: string, n: SecurityNotice) => hub.broadcastAgents(userId, { t: 'security', ...n, at: Date.now() });
  const failStreak = new Map<string, number>(); // failed unlocks in a row per account (passkey or password)
  const unlockFailed = (userId: string, phoneId: string, method: 'passkey' | 'password') => {
    const count = (failStreak.get(userId) ?? 0) + 1;
    failStreak.set(userId, count);
    security(userId, { event: 'unlock-failed', phoneId, method, count });
  };
  const passkeyTries = new Map<string, number[]>();
  const passkeyTry = (userId: string) => {
    const now = Date.now();
    const recent = (passkeyTries.get(userId) ?? []).filter((t) => now - t < PASSKEY_PER_ACCOUNT.windowMs);
    recent.push(now);
    passkeyTries.set(userId, recent.slice(-PASSKEY_PER_ACCOUNT.max * cfg.rateLimitScale - 1));
    if (recent.length > PASSKEY_PER_ACCOUNT.max * cfg.rateLimitScale) throw new HttpError(429, 'Too many fingerprint checks for this account. Wait a few minutes.');
  };

  // ---- public config ----
  fastify.get('/api/config', async () => ({ vapidPublicKey: pusher.publicKey, rpId: cfg.rpId }));
  fastify.get('/healthz', async () => ({ ok: true }));

  // ---- agent registration & pairing ----
  fastify.post('/api/agent/register', limit(10, '1 hour'), async (req) => {
    const b = parse(z.object({ name: z.string().min(1).max(80), publicKey: z.string().min(40).max(50) }), req.body);
    if (db.countUnclaimedAgents() > 2000) throw new HttpError(503, 'busy');
    const id = randomUUID().slice(0, 18);
    const token = rand(32);
    db.createAgent({ id, name: b.name, publicKey: b.publicKey, tokenHash: h(token) });
    return { agentId: id, token };
  });

  fastify.post('/api/pair/start', limit(20, '1 hour'), async (req) => {
    const agent = requireAgent(req);
    if (agent.user_id && db.countPhones(agent.user_id) >= cfg.maxPhonesPerUser) throw new HttpError(409, 'phone limit reached');
    const code = pairCode();
    const id = rand(12);
    const expiresAt = Date.now() + PAIR_TTL;
    db.createPairing({ id, code, agentId: agent.id, expiresAt });
    return { code, expiresAt, pairingId: id };
  });

  function openPairing(code: string) {
    const p = db.pairingByCode(code);
    if (!p || p.used || p.expires_at < Date.now()) throw new HttpError(410, 'pairing code expired or already used');
    const agent = db.agentById(p.agent_id);
    if (!agent) throw new HttpError(410, 'agent gone');
    return { p, agent };
  }

  fastify.post('/api/pair/options', limit(20, '1 minute'), async (req) => {
    const b = parse(z.object({ code: z.string().regex(/^[A-Za-z0-9]{6,16}$/) }), req.body);
    const { agent } = openPairing(b.code.toUpperCase());
    const userId = agent.user_id ?? rand(16);
    const options = await generateRegistrationOptions({
      rpName: 'ccpocket', rpID: cfg.rpId, userName: 'ccpocket', userDisplayName: 'ccpocket',
      userID: utf8(userId), attestationType: 'none',
      // No excludeCredentials: re-linking a phone that still holds an older passkey must work. A second passkey is harmless; linking is gated by the PC approval, not by the passkey.
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = putChallenge(options.challenge, { userId, code: b.code.toUpperCase() });
    return { options, challengeId, agentId: agent.id, agentName: agent.name };
  });

  const pending = new Map<string, PendingPairing>();

  fastify.post('/api/pair/complete', limit(10, '1 minute'), async (req) => {
    const b = parse(z.object({
      code: z.string().regex(/^[A-Za-z0-9]{6,16}$/), challengeId: z.string().max(100),
      phoneName: z.string().min(1).max(60), phonePublicKey: z.string().min(40).max(50),
      registration: z.record(z.string(), z.unknown()),
    }), req.body);
    const code = b.code.toUpperCase();
    const ch = takeChallenge(b.challengeId);
    if (ch.data?.code !== code) throw new HttpError(400, 'challenge mismatch');
    const { p, agent } = openPairing(code);
    const agentConn = hub.agents.get(agent.id);
    if (!agentConn) throw new HttpError(409, 'your PC is offline; start the ccpocket service and retry');
    if (agent.user_id && db.countPhones(agent.user_id) >= cfg.maxPhonesPerUser) throw new HttpError(409, 'phone limit reached');

    let v;
    try {
      v = await verifyRegistrationResponse({
        response: b.registration as never, expectedChallenge: ch.challenge,
        expectedOrigin: cfg.origin, expectedRPID: cfg.rpId, requireUserVerification: true,
      });
    } catch { throw new HttpError(400, 'passkey verification failed'); }
    if (!v.verified || !v.registrationInfo) throw new HttpError(400, 'passkey verification failed');

    const claim = rand(24);
    if (!db.usePairing(p.id, h(claim))) throw new HttpError(410, 'pairing code already used');
    const phoneId = randomUUID().slice(0, 18);
    const cred = v.registrationInfo.credential;
    const pp: PendingPairing = {
      pairingId: p.id, agentId: agent.id, userId: String(ch.data.userId),
      phone: { id: phoneId, name: b.phoneName, publicKey: b.phonePublicKey },
      passkey: { id: cred.id, publicKey: Buffer.from(cred.publicKey), counter: cred.counter, transports: cred.transports },
      timer: setTimeout(() => { pending.delete(p.id); db.setPairingStatus(p.id, 'expired'); }, 120_000),
    };
    pp.timer.unref();
    pending.set(p.id, pp);
    hub.send(agentConn.ws, {
      t: 'pair.request', pairingId: p.id, phoneId, phoneName: b.phoneName,
      phonePublicKey: b.phonePublicKey, code: fingerprintCode(agent.public_key, b.phonePublicKey),
    });
    fastify.log.info({ pairingId: p.id, agentId: agent.id }, 'pair.request');
    return { pairingId: p.id, claim, phoneId, agentId: agent.id };
  });

  fastify.post('/api/pair/status', limit(120, '1 minute'), async (req, reply) => {
    const b = parse(z.object({ pairingId: z.string().max(64), claim: z.string().max(100) }), req.body);
    const p = db.pairingById(b.pairingId);
    if (!p || p.claim_hash !== h(b.claim)) throw new HttpError(404, 'unknown pairing');
    if (p.status === 'approved' && p.phone_id) {
      if (!db.claimPairing(p.id)) throw new HttpError(410, 'already claimed');
      const phone = db.phoneById(p.phone_id)!;
      startSession(reply, phone.user_id, phone.id, true);
      return { status: 'approved', phoneId: phone.id, agentId: p.agent_id };
    }
    return { status: p.status };
  });

  function onPairDecision(agentId: string, pairingId: string, approve: boolean) {
    const pp = pending.get(pairingId);
    if (!pp || pp.agentId !== agentId) return;
    pending.delete(pairingId);
    clearTimeout(pp.timer);
    if (!approve) return db.setPairingStatus(pairingId, 'denied');
    try {
      db.commitPhone({ agentId, userId: pp.userId, phone: pp.phone, passkey: pp.passkey });
      db.setPairingStatus(pairingId, 'approved', pp.phone.id);
      // The agent now has a user: move its live connection out of the "pending" scope.
      const live = hub.agents.get(agentId);
      if (live) { hub.removeAgent(live); live.userId = pp.userId; hub.addAgent(live); }
    } catch (e) {
      fastify.log.error({ err: (e as Error).message }, 'commit phone failed');
      db.setPairingStatus(pairingId, 'denied');
    }
  }

  // ---- phone auth ----
  fastify.post('/api/auth/passkey/options', limit(30, '1 minute'), async () => {
    const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required' });
    return { options, challengeId: putChallenge(options.challenge) };
  });

  fastify.post('/api/auth/passkey/verify', limit(15, '1 minute'), async (req, reply) => {
    const b = parse(z.object({ challengeId: z.string().max(100), response: z.record(z.string(), z.unknown()) }), req.body);
    const ch = takeChallenge(b.challengeId);
    const key = db.passkeyById(String(b.response.id));
    if (!key) throw new HttpError(401, 'unknown passkey');
    const phone = db.phoneById(key.phone_id);
    if (!phone || phone.revoked) throw new HttpError(401, 'phone revoked');
    passkeyTry(key.user_id);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response as never, expectedChallenge: ch.challenge, expectedOrigin: cfg.origin, expectedRPID: cfg.rpId,
        credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter, transports: JSON.parse(key.transports ?? '[]') },
        requireUserVerification: true,
      });
    } catch { v = null; }
    if (!v?.verified) { unlockFailed(key.user_id, key.phone_id, 'passkey'); throw new HttpError(401, 'passkey verification failed'); }
    db.setPasskeyCounter(key.id, v.authenticationInfo.newCounter);
    failStreak.delete(key.user_id);
    startSession(reply, key.user_id, key.phone_id, true);
    security(key.user_id, { event: 'login', phoneId: key.phone_id, method: 'passkey' });
    return { ok: true, phoneId: key.phone_id };
  });

  fastify.post('/api/auth/step-up/options', limit(30, '1 minute'), async (req) => {
    const s = requireSession(req);
    const keys = db.passkeysOfUser(s.user_id).filter((k) => k.phone_id === s.phone_id);
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpId, userVerification: 'required', allowCredentials: keys.map((k) => ({ id: k.id })),
    });
    return { options, challengeId: putChallenge(options.challenge, { sid: s.hash }) };
  });

  fastify.post('/api/auth/step-up', limit(15, '1 minute'), async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ challengeId: z.string().max(100), response: z.record(z.string(), z.unknown()) }), req.body);
    const ch = takeChallenge(b.challengeId);
    if (ch.data?.sid !== s.hash) throw new HttpError(400, 'challenge mismatch');
    const key = db.passkeyById(String(b.response.id));
    if (!key || key.phone_id !== s.phone_id) throw new HttpError(401, 'unknown passkey');
    passkeyTry(s.user_id);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response as never, expectedChallenge: ch.challenge, expectedOrigin: cfg.origin, expectedRPID: cfg.rpId,
        credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter, transports: JSON.parse(key.transports ?? '[]') },
        requireUserVerification: true,
      });
    } catch { v = null; }
    if (!v?.verified) { unlockFailed(s.user_id, s.phone_id, 'passkey'); throw new HttpError(401, 'passkey verification failed'); }
    db.setPasskeyCounter(key.id, v.authenticationInfo.newCounter);
    failStreak.delete(s.user_id);
    const at = Date.now();
    db.setStepUp(s.hash, at);
    security(s.user_id, { event: 'step-up', phoneId: s.phone_id });
    return { ok: true, validUntil: at + STEP_UP_WINDOW };
  });

  fastify.post('/api/auth/password', limit(10, '1 minute'), async (req, reply) => {
    const b = parse(z.object({ phoneId: z.string().max(64), password: z.string().min(1).max(200) }), req.body);
    const phone = db.phoneById(b.phoneId);
    const user = phone && !phone.revoked ? db.userById(phone.user_id) : undefined;
    const fail = () => new HttpError(401, 'wrong password');
    if (!phone || !user || !user.password_hash) throw fail();
    const switchedOff = 'Password sign-in is switched off after too many wrong tries. Unlock with your fingerprint, or run "ccpocket unlock" on your PC.';
    if (user.password_locked) throw new HttpError(423, switchedOff);
    const now = Date.now();
    if (user.locked_until > now) throw new HttpError(429, `Too many wrong tries. Wait ${Math.ceil((user.locked_until - now) / 1000)} seconds, then try again.`);
    let ok = false;
    try { ok = await argonVerify(user.password_hash, b.password); } catch { ok = false; }
    if (!ok) {
      const n = user.failed_count + 1;
      const hard = n >= PASSWORD_HARD_LOCK;
      db.recordPasswordFailure(user.id, n, hard ? 0 : now + passwordDelay(n), hard);
      unlockFailed(user.id, phone.id, 'password');
      if (hard) { security(user.id, { event: 'password-locked', phoneId: phone.id, count: n }); throw new HttpError(423, `Wrong password. ${switchedOff}`); }
      throw fail();
    }
    db.clearPasswordFailures(user.id);
    failStreak.delete(user.id);
    startSession(reply, user.id, phone.id, false);
    security(user.id, { event: 'login', phoneId: phone.id, method: 'password' });
    return { ok: true, phoneId: phone.id };
  });

  fastify.post('/api/auth/password/set', limit(10, '1 minute'), async (req) => {
    const s = requireStepUp(req);
    const b = parse(z.object({ password: z.string().min(10).max(200) }), req.body);
    db.setPassword(s.user_id, await argonHash(b.password));
    security(s.user_id, { event: 'password-set', phoneId: s.phone_id });
    return { ok: true };
  });

  fastify.post('/api/auth/logout', async (req, reply) => {
    const s = sessionOf(req);
    if (s) db.deleteSession(s.hash);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  fastify.get('/api/me', async (req) => {
    const s = requireSession(req);
    const user = db.userById(s.user_id)!;
    return {
      userId: s.user_id, phoneId: s.phone_id, hasPassword: !!user.password_hash,
      stepUpValidUntil: s.last_step_up + STEP_UP_WINDOW,
      agents: db.agentsOfUser(s.user_id).map((a) => ({ id: a.id, name: a.name, online: hub.agents.has(a.id) })),
    };
  });

  // ---- devices ----
  function revoke(userId: string, phoneId: string) {
    const phone = db.phoneById(phoneId);
    if (!phone || phone.user_id !== userId) throw new HttpError(404, 'no such phone');
    db.revokePhone(phoneId);
    hub.kickPhone(phoneId);
    hub.broadcastAgents(userId, { t: 'phone.revoked', phoneId });
  }
  fastify.get('/api/devices', async (req) => {
    const s = requireSession(req);
    return {
      phones: db.phonesOfUser(s.user_id).map((p) => ({ id: p.id, name: p.name, lastSeen: p.last_seen, online: hub.phones.has(p.id), current: p.id === s.phone_id })),
      agents: db.agentsOfUser(s.user_id).map((a) => ({ id: a.id, name: a.name, lastSeen: a.last_seen, online: hub.agents.has(a.id) })),
    };
  });
  fastify.delete<{ Params: { id: string } }>('/api/devices/:id', async (req) => {
    const s = requireStepUp(req);
    revoke(s.user_id, req.params.id);
    return { ok: true };
  });
  // agent-side equivalents (ccpocket devices / devices revoke)
  fastify.get('/api/agent/phones', async (req) => {
    const a = requireAgent(req);
    if (!a.user_id) return { phones: [] };
    return { phones: db.phonesOfUser(a.user_id).map((p) => ({ id: p.id, name: p.name, lastSeen: p.last_seen, online: hub.phones.has(p.id) })) };
  });
  // panic on the PC: sign every phone out at once (they stay paired)
  fastify.post('/api/agent/sessions/revoke-all', limit(10, '1 minute'), async (req) => {
    const a = requireAgent(req);
    if (!a.user_id) return { ok: true, sessions: 0, phones: 0 };
    const sessions = db.deleteSessionsOfUser(a.user_id);
    const phones = hub.signOutPhones(a.user_id);
    return { ok: true, sessions, phones };
  });
  // `ccpocket unlock` on the PC: password sign-in works again after a lockout
  fastify.post('/api/agent/unlock', limit(10, '1 minute'), async (req) => {
    const a = requireAgent(req);
    if (!a.user_id) return { ok: true, wasLocked: false };
    const u = db.userById(a.user_id);
    const wasLocked = !!u && (u.password_locked === 1 || u.locked_until > Date.now());
    db.clearPasswordFailures(a.user_id);
    failStreak.delete(a.user_id); passkeyTries.delete(a.user_id);
    return { ok: true, wasLocked };
  });
  // `ccpocket rotate`: a new token and public key for this PC. The old token stops working at once, and every phone is
  // removed (sessions, passkeys, push): phones pinned the old key, so they pair again with a fresh QR code.
  fastify.post('/api/agent/rotate', limit(5, '1 hour'), async (req) => {
    const a = requireAgent(req);
    const b = parse(z.object({ publicKey: z.string().min(40).max(50) }), req.body);
    const token = rand(32);
    db.rotateAgent(a.id, h(token), b.publicKey);
    let phones = 0;
    if (a.user_id) for (const p of db.phonesOfUser(a.user_id)) { revoke(a.user_id, p.id); phones++; }
    hub.agents.get(a.id)?.ws.close(4401, 'token rotated');
    return { token, phones };
  });
  fastify.delete<{ Params: { id: string } }>('/api/agent/phones/:id', async (req) => {
    const a = requireAgent(req);
    if (!a.user_id) throw new HttpError(404, 'no such phone');
    revoke(a.user_id, req.params.id);
    return { ok: true };
  });

  // ---- push ----
  fastify.post('/api/push/subscribe', limit(20, '1 minute'), async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({
      subscription: z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }),
    }), req.body);
    db.savePush(s.phone_id, JSON.stringify(b.subscription));
    return { ok: true };
  });
  fastify.post('/api/push/unsubscribe', async (req) => {
    const s = requireSession(req);
    db.deletePush(s.phone_id);
    return { ok: true };
  });

  // ---- websockets ----
  fastify.get('/ws/agent', { websocket: true }, (socket, req) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const agent = m ? db.agentByToken(h(m[1]!)) : undefined;
    if (!agent) { socket.close(4401, 'unauthorized'); return; }
    if (!agent.user_id) {
      // Not yet paired: keep the socket so the pair request can reach it. Use agent id as the routing scope.
    }
    const userKey = agent.user_id ?? `pending:${agent.id}`;
    const conn: Conn = { id: agent.id, userId: userKey, ws: socket, kind: 'agent', bucket: new Bucket(200, 100) };
    hub.addAgent(conn);
    db.touchAgent(agent.id);
    hub.send(socket, { t: 'hello', id: agent.id, peers: agent.user_id ? hub.onlinePhoneIds(agent.user_id) : [] });
    fastify.log.info({ agentId: agent.id }, 'agent connected');

    socket.on('message', (data) => {
      if (!conn.bucket.take()) { hub.send(socket, { t: 'error', code: 'rate-limited', message: 'slow down' }); return; }
      const f = parseFrame(data);
      if (!f) { hub.send(socket, { t: 'error', code: 'bad-frame', message: 'invalid frame' }); return; }
      const fresh = db.agentById(agent.id);
      switch (f.t) {
        case 'env': {
          if (f.env.from !== agent.id) return;
          const to = hub.phones.get(f.env.to);
          if (!to || to.userId !== conn.userId) return;
          hub.send(to.ws, f);
          fastify.log.debug({ kind: f.env.kind, size: f.env.ciphertext.length }, 'agent->phone');
          return;
        }
        case 'pair.decision': onPairDecision(agent.id, f.pairingId, f.approve); return;
        case 'notify': {
          if (!fresh?.user_id) return;
          for (const p of db.phonesOfUser(fresh.user_id)) {
            if (f.phoneId && f.phoneId !== p.id) continue;
            void pusher.notifyPhone(p.id, { title: f.title, body: f.body, projectId: f.projectId });
          }
          return;
        }
        case 'ping': hub.send(socket, { t: 'ping' }); db.touchAgent(agent.id); return;
        default: return;
      }
    });
    socket.on('close', () => { hub.removeAgent(conn); if (!closing) db.touchAgent(agent.id); });
    socket.on('error', () => socket.close());
  });

  fastify.get('/ws/phone', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    if (origin && origin !== cfg.origin) { socket.close(4403, 'origin'); return; }
    const s = sessionOf(req);
    if (!s) { socket.close(4401, 'unauthorized'); return; }
    const conn: Conn = { id: s.phone_id, userId: s.user_id, ws: socket, kind: 'phone', sessionHash: s.hash, bucket: new Bucket(100, 30) };
    hub.addPhone(conn);
    db.touchPhone(s.phone_id);
    hub.send(socket, { t: 'hello', id: s.phone_id, peers: hub.onlineAgentIds(s.user_id) });

    socket.on('message', (data) => {
      if (!conn.bucket.take()) { hub.send(socket, { t: 'error', code: 'rate-limited', message: 'slow down' }); return; }
      const f = parseFrame(data);
      if (!f) { hub.send(socket, { t: 'error', code: 'bad-frame', message: 'invalid frame' }); return; }
      if (f.t === 'ping') { hub.send(socket, { t: 'ping' }); return; }
      if (f.t !== 'env' || f.env.from !== s.phone_id) return;
      const live = db.sessionByHash(conn.sessionHash!);
      // an ended session (expired, signed out, panic) locks the app; only a revoked phone is told it was removed
      if (!live) { socket.close(4401, 'session ended'); return; }
      if (f.env.kind === 'risky' && Date.now() - live.last_step_up > STEP_UP_WINDOW) {
        hub.send(socket, { t: 'error', code: 'step-up-required', message: 'fresh passkey check required' });
        return;
      }
      const agent = hub.agents.get(f.env.to);
      if (!agent || agent.userId !== s.user_id) {
        hub.send(socket, { t: 'error', code: 'agent-offline', message: 'PC is offline' });
        return;
      }
      hub.send(agent.ws, f);
      fastify.log.debug({ kind: f.env.kind, size: f.env.ciphertext.length }, 'phone->agent');
    });
    socket.on('close', () => hub.removePhone(conn));
    socket.on('error', () => socket.close());
  });

  // ---- static PWA ----
  const dist = cfg.webDist ?? resolve(import.meta.dirname ?? '.', '../../web/dist');
  if (existsSync(dist)) {
    await fastify.register(fastifyStatic, { root: dist });
    fastify.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/ws/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not found' });
    });
  }

  return {
    fastify, db, hub,
    async start() {
      await fastify.listen({ port: cfg.port, host: cfg.host });
      const a = fastify.server.address();
      return typeof a === 'object' && a ? `http://127.0.0.1:${a.port}` : cfg.origin;
    },
    async close() {
      closing = true;
      clearInterval(sweep);
      for (const c of [...hub.agents.values(), ...hub.phones.values()]) c.ws.terminate();
      await fastify.close();
      db.close();
    },
  };
}
