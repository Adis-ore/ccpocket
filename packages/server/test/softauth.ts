// A minimal software WebAuthn authenticator (ES256, "none" attestation) for tests.
import { createHash, generateKeyPairSync, sign, randomBytes, type KeyObject } from 'node:crypto';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
type Cbor = number | string | Buffer | Map<Cbor, Cbor>;
function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  const parts: Buffer[] = [head(5, v.size)];
  for (const [k, val] of v) parts.push(cbor(k), cbor(val));
  return Buffer.concat(parts);
}

export class SoftAuthenticator {
  private priv: KeyObject; private pubJwk: { x: string; y: string };
  credId = randomBytes(16);
  counter = 0;
  userHandle: Buffer | null = null;
  constructor(private origin: string, private rpId: string) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = privateKey;
    this.pubJwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  }
  private clientData(type: string, challenge: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
  }
  create(options: { challenge: string; user: { id: string } }) {
    this.userHandle = Buffer.from(options.user.id, 'base64url');
    const cose = new Map<Cbor, Cbor>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(this.pubJwk.x, 'base64url')], [-3, Buffer.from(this.pubJwk.y, 'base64url')],
    ]);
    const credData = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.credId.length]), this.credId, cbor(cose)]);
    const counter = Buffer.alloc(4);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([0x45]), counter, credData]); // UP|UV|AT
    const att = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    const cd = this.clientData('webauthn.create', options.challenge);
    return {
      id: b64u(this.credId), rawId: b64u(this.credId), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), attestationObject: b64u(att), transports: ['internal'] },
    };
  }
  get(options: { challenge: string }) {
    this.counter += 1;
    const c = Buffer.alloc(4); c.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([0x05]), c]); // UP|UV
    const cd = this.clientData('webauthn.get', options.challenge);
    const sig = sign('sha256', Buffer.concat([authData, sha256(cd)]), { key: this.priv, dsaEncoding: 'der' });
    return {
      id: b64u(this.credId), rawId: b64u(this.credId), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: this.userHandle ? b64u(this.userHandle) : undefined },
    };
  }
}
