import type { WebSocket } from 'ws';
import { Envelope, RelayFrame, MAX_ENVELOPE_BYTES } from '@ccpocket/shared';

/** Token bucket per connection. */
export class Bucket {
  private tokens: number; private last = Date.now();
  constructor(private cap: number, private perSec: number) { this.tokens = cap; }
  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.cap, this.tokens + ((now - this.last) / 1000) * this.perSec);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface Conn { id: string; userId: string; ws: WebSocket; kind: 'agent' | 'phone'; sessionHash?: string; bucket: Bucket }

export class Hub {
  agents = new Map<string, Conn>();
  phones = new Map<string, Conn>();

  send(ws: WebSocket, frame: RelayFrame) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
  }

  addAgent(c: Conn) {
    this.agents.get(c.id)?.ws.close(4000, 'replaced');
    this.agents.set(c.id, c);
    this.broadcastPhones(c.userId, { t: 'presence', id: c.id, online: true });
  }
  removeAgent(c: Conn) {
    if (this.agents.get(c.id) === c) {
      this.agents.delete(c.id);
      this.broadcastPhones(c.userId, { t: 'presence', id: c.id, online: false });
    }
  }
  addPhone(c: Conn) {
    this.phones.get(c.id)?.ws.close(4000, 'replaced');
    this.phones.set(c.id, c);
    for (const a of this.agents.values()) if (a.userId === c.userId) this.send(a.ws, { t: 'presence', id: c.id, online: true });
  }
  removePhone(c: Conn) {
    if (this.phones.get(c.id) === c) {
      this.phones.delete(c.id);
      for (const a of this.agents.values()) if (a.userId === c.userId) this.send(a.ws, { t: 'presence', id: c.id, online: false });
    }
  }
  onlineAgentIds(userId: string) { return [...this.agents.values()].filter((a) => a.userId === userId).map((a) => a.id); }
  onlinePhoneIds(userId: string) { return [...this.phones.values()].filter((p) => p.userId === userId).map((p) => p.id); }
  broadcastPhones(userId: string, frame: RelayFrame) {
    for (const p of this.phones.values()) if (p.userId === userId) this.send(p.ws, frame);
  }
  broadcastAgents(userId: string, frame: RelayFrame) {
    for (const a of this.agents.values()) if (a.userId === userId) this.send(a.ws, frame);
  }
  /** Close every phone socket of a user as "signed out" (4401): the app locks, it does not forget the pairing. */
  signOutPhones(userId: string): number {
    let n = 0;
    for (const p of [...this.phones.values()]) if (p.userId === userId) { p.ws.close(4401, 'signed out'); n++; } // the close handler removes them
    return n;
  }
  kickPhone(phoneId: string) {
    const p = this.phones.get(phoneId);
    if (!p) return;
    this.send(p.ws, { t: 'revoked' });
    p.ws.close(4403, 'revoked');
    this.phones.delete(phoneId);
  }
}

export function parseFrame(data: unknown): RelayFrame | null {
  const raw = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data as Buffer[]) : Buffer.from(data as ArrayBuffer);
  if (raw.length > MAX_ENVELOPE_BYTES) return null;
  try {
    const r = RelayFrame.safeParse(JSON.parse(raw.toString('utf8')));
    return r.success ? r.data : null;
  } catch { return null; }
}
export { Envelope };
