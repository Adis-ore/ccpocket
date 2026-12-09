import nacl from 'tweetnacl';
// Plain btoa/atob/TextEncoder (Node 22+ and browsers): tweetnacl-util is CommonJS and breaks ESM named imports.
const encodeBase64 = (u: Uint8Array): string => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const decodeBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const decodeUTF8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const encodeUTF8 = (u: Uint8Array): string => new TextDecoder().decode(u);

export interface KeyPair {
  publicKey: string; // base64url
  secretKey: string; // base64url
}

const toUrl = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (s: string) => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  return b + '='.repeat((4 - (b.length % 4)) % 4);
};

export const b64u = {
  encode: (u: Uint8Array): string => toUrl(encodeBase64(u)),
  decode: (s: string): Uint8Array => decodeBase64(fromUrl(s)),
};

export function generateKeyPair(): KeyPair {
  const kp = nacl.box.keyPair();
  return { publicKey: b64u.encode(kp.publicKey), secretKey: b64u.encode(kp.secretKey) };
}

export function randomToken(bytes = 32): string {
  return b64u.encode(nacl.randomBytes(bytes));
}

/** Short numeric code for humans to compare, derived from both public keys. */
export function fingerprintCode(pubA: string, pubB: string): string {
  const [a, b] = [pubA, pubB].sort();
  const h = nacl.hash(decodeUTF8(`${a}|${b}`));
  const n = ((h[0]! << 24) | (h[1]! << 16) | (h[2]! << 8) | h[3]!) >>> 0;
  return String(n % 10000).padStart(4, '0');
}

export interface Sealed {
  nonce: string;
  ciphertext: string;
}

interface Plain {
  c: number; // per-direction counter
  k: string; // envelope kind, bound into the ciphertext
  p: unknown;
}

export class ReplayError extends Error {}
export class DecryptError extends Error {}

/**
 * One direction-aware secure channel between two key pairs.
 * Outgoing counter starts at 1; incoming must be strictly increasing.
 * Counters are persisted by the caller via `state` so they survive restarts.
 */
export class SecureChannel {
  private shared: Uint8Array;
  sendCounter: number;
  recvCounter: number;

  constructor(
    mySecretKey: string,
    theirPublicKey: string,
    state: { send?: number; recv?: number } = {},
  ) {
    this.shared = nacl.box.before(b64u.decode(theirPublicKey), b64u.decode(mySecretKey));
    this.sendCounter = state.send ?? 0;
    this.recvCounter = state.recv ?? 0;
  }

  seal(kind: string, payload: unknown): Sealed {
    const plain: Plain = { c: ++this.sendCounter, k: kind, p: payload };
    const nonce = nacl.randomBytes(nacl.box.nonceLength);
    const box = nacl.box.after(decodeUTF8(JSON.stringify(plain)), nonce, this.shared);
    return { nonce: b64u.encode(nonce), ciphertext: b64u.encode(box) };
  }

  open(kind: string, sealed: Sealed): unknown {
    let plain: Plain;
    try {
      const out = nacl.box.open.after(
        b64u.decode(sealed.ciphertext),
        b64u.decode(sealed.nonce),
        this.shared,
      );
      if (!out) throw new DecryptError('bad ciphertext');
      plain = JSON.parse(encodeUTF8(out)) as Plain;
    } catch (e) {
      if (e instanceof DecryptError) throw e;
      throw new DecryptError('bad ciphertext');
    }
    if (plain.k !== kind) throw new DecryptError('kind mismatch');
    if (typeof plain.c !== 'number' || plain.c <= this.recvCounter) {
      throw new ReplayError('replayed or out-of-order message');
    }
    this.recvCounter = plain.c;
    return plain.p;
  }
}
