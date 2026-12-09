import * as webpush from 'web-push';
import type { Db } from './db.js';
import type { ServerConfig } from './config.js';

export class Pusher {
  readonly publicKey?: string;
  private enabled = false;
  constructor(private db: Db, cfg: ServerConfig, private log: { warn: (o: object, m: string) => void }) {
    let pub = cfg.vapidPublicKey;
    let priv = cfg.vapidPrivateKey;
    if (!pub || !priv) {
      // Dev convenience: keep a generated pair in the database so subscriptions stay valid.
      pub = db.getMeta('vapid_public');
      priv = db.getMeta('vapid_private');
      if (!pub || !priv) {
        const k = webpush.generateVAPIDKeys();
        pub = k.publicKey; priv = k.privateKey;
        db.setMeta('vapid_public', pub); db.setMeta('vapid_private', priv);
      }
    }
    this.publicKey = pub;
    webpush.setVapidDetails(cfg.origin.startsWith('https://') ? cfg.origin : 'mailto:admin@ccpocket.invalid', pub, priv);
    this.enabled = true;
  }

  async notifyPhone(phoneId: string, payload: { title: string; body: string; projectId?: string }) {
    if (!this.enabled) return false;
    const raw = this.db.pushOfPhone(phoneId);
    if (!raw) return false;
    try {
      await webpush.sendNotification(JSON.parse(raw), JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
      return true;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) this.db.deletePush(phoneId);
      this.log.warn({ phoneId, status }, 'push failed');
      return false;
    }
  }
}
