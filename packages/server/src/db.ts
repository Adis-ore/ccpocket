import Database from 'better-sqlite3';

export interface UserRow { id: string; created_at: number; password_hash: string | null; failed_count: number; locked_until: number; password_locked: number }
export interface PasskeyRow { id: string; user_id: string; phone_id: string; public_key: Buffer; counter: number; transports: string | null }
export interface AgentRow { id: string; user_id: string | null; name: string; public_key: string; token_hash: string; last_seen: number | null; created_at: number }
export interface PhoneRow { id: string; user_id: string; name: string; public_key: string; revoked: number; last_seen: number | null; created_at: number }
export interface PairingRow { id: string; code: string; agent_id: string; expires_at: number; used: number; claim_hash: string | null; status: string; phone_id: string | null; claimed: number }
export interface SessionRow { id_hash: string; user_id: string; phone_id: string; expires_at: number; last_step_up: number }

/** The only place SQL lives, so Postgres can replace it later. */
export class Db {
  private db: Database.Database;
  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, password_hash TEXT, failed_count INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, public_key TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, last_seen INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS phones (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, public_key TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, last_seen INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, phone_id TEXT NOT NULL REFERENCES phones(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pairings (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, claim_hash TEXT, status TEXT NOT NULL DEFAULT 'open', phone_id TEXT, claimed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS push_subscriptions (phone_id TEXT PRIMARY KEY REFERENCES phones(id) ON DELETE CASCADE, subscription TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, phone_id TEXT NOT NULL REFERENCES phones(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, last_step_up INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // added later: password sign-in switched off after too many wrong tries, until `ccpocket unlock` on the PC
    const cols = this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'password_locked')) this.db.exec('ALTER TABLE users ADD COLUMN password_locked INTEGER NOT NULL DEFAULT 0');
  }
  close() { this.db.close(); }

  getMeta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key=?').get(key) as { value: string } | undefined)?.value;
  }
  setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }

  // agents
  createAgent(a: { id: string; name: string; publicKey: string; tokenHash: string }) {
    this.db.prepare('INSERT INTO agents(id,name,public_key,token_hash,created_at) VALUES(?,?,?,?,?)').run(a.id, a.name, a.publicKey, a.tokenHash, Date.now());
  }
  agentByToken(tokenHash: string) { return this.db.prepare('SELECT * FROM agents WHERE token_hash=?').get(tokenHash) as AgentRow | undefined; }
  agentById(id: string) { return this.db.prepare('SELECT * FROM agents WHERE id=?').get(id) as AgentRow | undefined; }
  agentsOfUser(userId: string) { return this.db.prepare('SELECT * FROM agents WHERE user_id=?').all(userId) as AgentRow[]; }
  touchAgent(id: string) { this.db.prepare('UPDATE agents SET last_seen=? WHERE id=?').run(Date.now(), id); }
  countAgents(userId: string) { return (this.db.prepare('SELECT COUNT(*) c FROM agents WHERE user_id=?').get(userId) as { c: number }).c; }
  deleteAgent(id: string) { this.db.prepare('DELETE FROM agents WHERE id=?').run(id); }
  /** `ccpocket rotate`: new token and public key for the same agent. */
  rotateAgent(id: string, tokenHash: string, publicKey: string) { this.db.prepare('UPDATE agents SET token_hash=?, public_key=? WHERE id=?').run(tokenHash, publicKey, id); }
  purgeUnclaimedAgents(olderThan: number) { this.db.prepare('DELETE FROM agents WHERE user_id IS NULL AND created_at<?').run(olderThan); }
  countUnclaimedAgents() { return (this.db.prepare('SELECT COUNT(*) c FROM agents WHERE user_id IS NULL').get() as { c: number }).c; }

  // users
  userById(id: string) { return this.db.prepare('SELECT * FROM users WHERE id=?').get(id) as UserRow | undefined; }
  setPassword(userId: string, hash: string) { this.db.prepare('UPDATE users SET password_hash=?, failed_count=0, locked_until=0, password_locked=0 WHERE id=?').run(hash, userId); }
  /** A wrong password: count it, set the wait before the next try, and switch password sign-in off when told to. */
  recordPasswordFailure(userId: string, failedCount: number, lockedUntil: number, hardLock: boolean) {
    this.db.prepare('UPDATE users SET failed_count=?, locked_until=?, password_locked=? WHERE id=?').run(failedCount, lockedUntil, hardLock ? 1 : 0, userId);
  }
  /** Right password, or `ccpocket unlock` on the PC. */
  clearPasswordFailures(userId: string) { this.db.prepare('UPDATE users SET failed_count=0, locked_until=0, password_locked=0 WHERE id=?').run(userId); }

  // pairings
  createPairing(p: { id: string; code: string; agentId: string; expiresAt: number }) {
    this.db.prepare('INSERT INTO pairings(id,code,agent_id,expires_at) VALUES(?,?,?,?)').run(p.id, p.code, p.agentId, p.expiresAt);
  }
  pairingByCode(code: string) { return this.db.prepare('SELECT * FROM pairings WHERE code=?').get(code) as PairingRow | undefined; }
  pairingById(id: string) { return this.db.prepare('SELECT * FROM pairings WHERE id=?').get(id) as PairingRow | undefined; }
  /** Atomically mark a pairing code as used; returns false if it was already used. */
  usePairing(id: string, claimHash: string): boolean {
    return this.db.prepare("UPDATE pairings SET used=1, claim_hash=?, status='pending' WHERE id=? AND used=0").run(claimHash, id).changes === 1;
  }
  setPairingStatus(id: string, status: string, phoneId?: string) {
    this.db.prepare('UPDATE pairings SET status=?, phone_id=COALESCE(?,phone_id) WHERE id=?').run(status, phoneId ?? null, id);
  }
  claimPairing(id: string): boolean { return this.db.prepare('UPDATE pairings SET claimed=1 WHERE id=? AND claimed=0').run(id).changes === 1; }
  purgePairings(now: number) { this.db.prepare('DELETE FROM pairings WHERE expires_at<?').run(now - 3600_000); }

  /** Commit an approved phone: creates the user if needed, the phone and its passkey in one transaction. */
  commitPhone(x: { agentId: string; userId: string; phone: { id: string; name: string; publicKey: string }; passkey: { id: string; publicKey: Buffer; counter: number; transports?: string[] } }) {
    this.db.transaction(() => {
      if (!this.userById(x.userId)) this.db.prepare('INSERT INTO users(id,created_at) VALUES(?,?)').run(x.userId, Date.now());
      this.db.prepare('UPDATE agents SET user_id=? WHERE id=? AND (user_id IS NULL OR user_id=?)').run(x.userId, x.agentId, x.userId);
      this.db.prepare('INSERT INTO phones(id,user_id,name,public_key,created_at) VALUES(?,?,?,?,?)').run(x.phone.id, x.userId, x.phone.name, x.phone.publicKey, Date.now());
      this.db.prepare('INSERT INTO passkeys(id,user_id,phone_id,public_key,counter,transports,created_at) VALUES(?,?,?,?,?,?,?)').run(x.passkey.id, x.userId, x.phone.id, x.passkey.publicKey, x.passkey.counter, JSON.stringify(x.passkey.transports ?? []), Date.now());
    })();
  }

  // phones
  phoneById(id: string) { return this.db.prepare('SELECT * FROM phones WHERE id=?').get(id) as PhoneRow | undefined; }
  phonesOfUser(userId: string) { return this.db.prepare('SELECT * FROM phones WHERE user_id=? AND revoked=0').all(userId) as PhoneRow[]; }
  countPhones(userId: string) { return (this.db.prepare('SELECT COUNT(*) c FROM phones WHERE user_id=? AND revoked=0').get(userId) as { c: number }).c; }
  touchPhone(id: string) { this.db.prepare('UPDATE phones SET last_seen=? WHERE id=?').run(Date.now(), id); }
  /** Revoke: flag the phone, drop its sessions, passkeys and push subscription. */
  revokePhone(id: string) {
    this.db.transaction(() => {
      this.db.prepare('UPDATE phones SET revoked=1 WHERE id=?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE phone_id=?').run(id);
      this.db.prepare('DELETE FROM push_subscriptions WHERE phone_id=?').run(id);
      this.db.prepare('DELETE FROM passkeys WHERE phone_id=?').run(id);
    })();
  }

  // passkeys
  passkeyById(id: string) { return this.db.prepare('SELECT * FROM passkeys WHERE id=?').get(id) as PasskeyRow | undefined; }
  passkeysOfUser(userId: string) { return this.db.prepare('SELECT * FROM passkeys WHERE user_id=?').all(userId) as PasskeyRow[]; }
  setPasskeyCounter(id: string, counter: number) { this.db.prepare('UPDATE passkeys SET counter=? WHERE id=?').run(counter, id); }

  // sessions
  createSession(s: SessionRow) {
    this.db.prepare('INSERT INTO sessions(id_hash,user_id,phone_id,expires_at,last_step_up) VALUES(?,?,?,?,?)').run(s.id_hash, s.user_id, s.phone_id, s.expires_at, s.last_step_up);
  }
  sessionByHash(h: string) {
    return this.db.prepare('SELECT s.* FROM sessions s JOIN phones p ON p.id=s.phone_id WHERE s.id_hash=? AND s.expires_at>? AND p.revoked=0').get(h, Date.now()) as SessionRow | undefined;
  }
  deleteSession(h: string) { this.db.prepare('DELETE FROM sessions WHERE id_hash=?').run(h); }
  /** Sign every phone of a user out (panic). The phones stay paired; they unlock again with their passkey. */
  deleteSessionsOfUser(userId: string): number { return this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId).changes; }
  setStepUp(h: string, at: number) { this.db.prepare('UPDATE sessions SET last_step_up=? WHERE id_hash=?').run(at, h); }

  // push
  savePush(phoneId: string, subscription: string) {
    this.db.prepare('INSERT INTO push_subscriptions(phone_id,subscription,created_at) VALUES(?,?,?) ON CONFLICT(phone_id) DO UPDATE SET subscription=excluded.subscription').run(phoneId, subscription, Date.now());
  }
  pushOfPhone(phoneId: string) { return (this.db.prepare('SELECT subscription FROM push_subscriptions WHERE phone_id=?').get(phoneId) as { subscription: string } | undefined)?.subscription; }
  deletePush(phoneId: string) { this.db.prepare('DELETE FROM push_subscriptions WHERE phone_id=?').run(phoneId); }
}
