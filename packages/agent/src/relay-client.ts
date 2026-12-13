import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { RelayFrame } from '@ccpocket/shared';

export interface RelayEvents {
  frame: [RelayFrame];
  open: [];
  close: [];
}

/** Outbound WSS connection with exponential backoff (1s..60s + jitter), heartbeat and sleep detection. */
export class RelayClient extends EventEmitter<RelayEvents> {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private hb: NodeJS.Timeout | null = null;
  private lastRx = 0;
  private lastTick = Date.now();
  connected = false;

  constructor(private relayUrl: string, private token: string, private log: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void }) { super(); }

  static backoff(attempt: number, rnd = Math.random): number {
    const base = Math.min(60_000, 1000 * 2 ** attempt);
    return Math.round(base / 2 + rnd() * (base / 2)); // 50–100% of the cap: jitter
  }

  start() { this.stopped = false; this.connect(); this.startHeartbeat(); }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.hb) clearInterval(this.hb);
    this.ws?.terminate();
  }
  /** `ccpocket rotate`: use the new token from now on (the relay has already closed the old connection). */
  setToken(token: string) { this.token = token; this.reconnectNow(); }
  /** Drop and reconnect now (network change, wake from sleep). */
  reconnectNow() {
    if (this.stopped) return;
    this.attempt = 0;
    this.ws?.terminate();
  }
  send(frame: RelayFrame): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private connect() {
    if (this.stopped) return;
    const url = this.relayUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws/agent';
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.token}` }, handshakeTimeout: 15_000 });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0; this.connected = true; this.lastRx = Date.now();
      this.log.info('relay connected');
      this.emit('open');
    });
    ws.on('message', (data) => {
      this.lastRx = Date.now();
      try {
        const r = RelayFrame.safeParse(JSON.parse(data.toString()));
        if (r.success) this.emit('frame', r.data);
      } catch { /* ignore garbage */ }
    });
    const onGone = () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false; this.ws = null;
      if (was) this.emit('close');
      if (this.stopped) return;
      const delay = RelayClient.backoff(this.attempt++);
      this.log.warn(`relay disconnected, retrying in ${delay}ms`);
      this.timer = setTimeout(() => this.connect(), delay);
    };
    ws.on('close', onGone);
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('unexpected-response', () => ws.terminate());
  }

  private startHeartbeat() {
    this.hb = setInterval(() => {
      const now = Date.now();
      const slept = now - this.lastTick > 45_000; // timers froze: the PC slept
      this.lastTick = now;
      if (slept) { this.log.info('resumed after sleep'); this.reconnectNow(); return; }
      if (!this.connected) return;
      if (now - this.lastRx > 50_000) { this.ws?.terminate(); return; } // dead link
      this.send({ t: 'ping' });
    }, 20_000);
    this.hb.unref();
  }
}

/** Small REST helper for the relay. */
export async function relayHttp<T>(relayUrl: string, method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(relayUrl.replace(/\/$/, '') + path, {
    method,
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* */ }
  if (!res.ok) throw new Error((json as { error?: string } | null)?.error ?? `relay returned ${res.status}`);
  return json as T;
}
