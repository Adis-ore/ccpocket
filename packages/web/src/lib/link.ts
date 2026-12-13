import { AgentMsg, SecureChannel, isRisky, type PhoneMsg, type RelayFrame } from '@ccpocket/shared';
import { ensureStepUp, setStepUpUntil } from './auth';
import type { Identity } from './identity';

/** downSince: when the relay last stopped being reachable (null while the socket is open). */
export interface LinkState { ws: 'connecting' | 'open' | 'closed'; agentOnline: boolean; offlineSince: number | null; downSince: number | null }
type Listener = () => void;
const QUEUE_MS = 30_000;

/** Encrypted connection to the PC through the relay. Queues sends for 30 s, then reports a visible error. */
export class Link {
  state: LinkState = { ws: 'connecting', agentOnline: false, offlineSince: Date.now(), downSince: Date.now() };
  private ws: WebSocket | null = null;
  private ch: SecureChannel;
  private queue: { env: RelayFrame; at: number; onDrop: () => void }[] = [];
  private attempt = 0;
  private timer: number | null = null;
  private stopped = false;
  private stateListeners = new Set<Listener>();
  onMessage: (m: AgentMsg) => void = () => undefined;
  onError: (message: string, code?: string) => void = () => undefined;
  onRevoked: () => void = () => undefined;
  /** The relay ended this phone's session (expired, signed out, panic): lock; the pairing stays. */
  onSignedOut: () => void = () => undefined;

  constructor(private id: Identity) {
    // Counter starts at the clock so it keeps growing across page loads (the agent rejects replays).
    this.ch = new SecureChannel(id.secretKey, id.agent.publicKey, { send: Date.now() });
  }

  subscribe(fn: Listener) { this.stateListeners.add(fn); return () => { this.stateListeners.delete(fn); }; }
  private set(p: Partial<LinkState>) { this.state = { ...this.state, ...p }; this.stateListeners.forEach((f) => f()); }

  start() { this.stopped = false; this.connect(); window.addEventListener('online', this.nudge); document.addEventListener('visibilitychange', this.nudge); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.ws?.close(); window.removeEventListener('online', this.nudge); document.removeEventListener('visibilitychange', this.nudge); }
  /** Connect again right now instead of waiting for the back-off ("Try again", or coming back from the Tailscale app). */
  retry() { if (this.stopped) return; this.attempt = 0; this.ws?.close(); this.connect(); }
  private nudge = () => { if (document.visibilityState !== 'hidden' && this.ws?.readyState !== WebSocket.OPEN) this.retry(); };

  private connect() {
    if (this.stopped) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.set({ ws: 'connecting' });
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/phone`);
    this.ws = ws;
    ws.onopen = () => { this.attempt = 0; this.set({ ws: 'open', downSince: null }); this.flush(); };
    ws.onmessage = (e) => { try { this.onFrame(JSON.parse(String(e.data)) as RelayFrame); } catch { /* ignore */ } };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.set({ ws: 'closed', downSince: this.state.downSince ?? Date.now() });
      if (e.code === 4403) { this.onRevoked(); return; }
      if (e.code === 4401) { this.onSignedOut(); return; } // session over: unlock again with the passkey
      if (this.stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.attempt++) * (0.5 + Math.random() / 2);
      this.timer = window.setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => undefined;
  }

  private setAgent(online: boolean) {
    if (online === this.state.agentOnline && (online || this.state.offlineSince)) return;
    this.set({ agentOnline: online, offlineSince: online ? null : Date.now() });
    if (online) this.flush();
  }

  private onFrame(f: RelayFrame) {
    switch (f.t) {
      case 'hello': this.setAgent(f.peers.includes(this.id.agent.id)); break;
      case 'presence': if (f.id === this.id.agent.id) this.setAgent(f.online); break;
      case 'revoked': this.onRevoked(); break;
      case 'error':
        if (f.code === 'agent-offline') this.setAgent(false);
        else if (f.code === 'step-up-required') { setStepUpUntil(0); this.onError('Fingerprint check needed — try again.', f.code); }
        else this.onError(f.message, f.code);
        break;
      case 'env': {
        try {
          const m = AgentMsg.safeParse(this.ch.open(f.env.kind, f.env));
          if (m.success) this.onMessage(m.data);
        } catch { /* tampered or replayed: drop */ }
        break;
      }
      default: break;
    }
  }

  /** Send to the PC. Risky messages trigger a fresh passkey check first. */
  async send(msg: PhoneMsg): Promise<void> {
    const risky = isRisky(msg);
    if (risky) await ensureStepUp();
    const kind = risky ? 'risky' : 'msg';
    const frame: RelayFrame = { t: 'env', env: { to: this.id.agent.id, from: this.id.phoneId, kind, ...this.ch.seal(kind, msg) } };
    this.queue.push({ env: frame, at: Date.now(), onDrop: () => this.onError('Message not sent: your PC did not respond within 30 seconds.') });
    this.flush();
  }

  private flush() {
    const now = Date.now();
    this.queue = this.queue.filter((q) => { if (now - q.at > QUEUE_MS) { q.onDrop(); return false; } return true; });
    if (this.ws?.readyState !== WebSocket.OPEN || !this.state.agentOnline) {
      if (this.queue.length) window.setTimeout(() => this.flush(), 1000);
      return;
    }
    for (const q of this.queue) this.ws.send(JSON.stringify(q.env));
    this.queue = [];
  }
}
