import { b64u, generateKeyPair } from '@ccpocket/shared';
import { idbClear, idbGet, idbSet } from './idb';

export interface Identity {
  phoneId: string;
  publicKey: string;
  secretKey: string;
  agent: { id: string; publicKey: string; name?: string };
}
interface Stored { phoneId: string; publicKey: string; iv: Uint8Array; sealed: Uint8Array; agent: Identity['agent'] }
interface Pending { publicKey: string; iv: Uint8Array; sealed: Uint8Array }

/**
 * The X25519 secret is raw bytes (WebCrypto has no X25519 + XSalsa20), so it is wrapped with an AES-GCM key that is
 * generated non-extractable and kept in IndexedDB: a copy of the stored data alone cannot reveal the secret.
 */
async function wrapKey(): Promise<CryptoKey> {
  let k = await idbGet<CryptoKey>('wrap');
  if (!k) {
    k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await idbSet('wrap', k);
  }
  return k;
}
async function seal(secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await wrapKey(), b64u.decode(secret) as BufferSource));
  return { iv, sealed };
}
async function unseal(iv: Uint8Array, sealed: Uint8Array): Promise<string> {
  const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, await wrapKey(), sealed as BufferSource);
  return b64u.encode(new Uint8Array(out));
}

/** Create the phone key pair at the start of pairing; the secret never leaves this device. */
export async function createPendingKeys(): Promise<{ publicKey: string; secretKey: string }> {
  const kp = generateKeyPair();
  const s = await seal(kp.secretKey);
  await idbSet('pending', { publicKey: kp.publicKey, ...s } satisfies Pending);
  return kp;
}
export async function commitIdentity(phoneId: string, agent: Identity['agent']): Promise<void> {
  const p = await idbGet<Pending>('pending');
  if (!p) throw new Error('pairing state lost');
  await idbSet('identity', { phoneId, publicKey: p.publicKey, iv: p.iv, sealed: p.sealed, agent } satisfies Stored);
  await idbSet('pending', undefined);
  try { localStorage.setItem('ccp.paired', '1'); localStorage.setItem('ccp.phoneId', phoneId); } catch { /* private mode */ }
}
export async function loadIdentity(): Promise<Identity | null> {
  try {
    const s = await idbGet<Stored>('identity');
    if (!s) return null;
    return { phoneId: s.phoneId, publicKey: s.publicKey, secretKey: await unseal(s.iv, s.sealed), agent: s.agent };
  } catch { return null; }
}
/** Wipe keys (used when this phone is revoked). */
export async function clearIdentity(): Promise<void> {
  await idbClear();
  try { localStorage.removeItem('ccp.paired'); localStorage.removeItem('ccp.phoneId'); } catch { /* */ }
}
export const looksPaired = (): boolean => { try { return localStorage.getItem('ccp.paired') === '1'; } catch { return false; } };
export const storedPhoneId = (): string | null => { try { return localStorage.getItem('ccp.phoneId'); } catch { return null; } };
