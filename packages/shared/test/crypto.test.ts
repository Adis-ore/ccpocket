import { describe, it, expect } from 'vitest';
import {
  generateKeyPair, SecureChannel, ReplayError, DecryptError, fingerprintCode,
  PhoneMsg, isRisky, parsePairHash, buildPairUrl, Envelope,
} from '../src/index';

function pair() {
  const a = generateKeyPair();
  const b = generateKeyPair();
  return {
    a, b,
    ab: new SecureChannel(a.secretKey, b.publicKey),
    ba: new SecureChannel(b.secretKey, a.publicKey),
  };
}

describe('crypto', () => {
  it('encrypts and decrypts', () => {
    const { ab, ba } = pair();
    const s = ab.seal('msg', { hello: 'world' });
    expect(s.ciphertext).not.toContain('hello');
    expect(ba.open('msg', s)).toEqual({ hello: 'world' });
  });
  it('uses fresh nonces', () => {
    const { ab } = pair();
    expect(ab.seal('msg', 1).nonce).not.toBe(ab.seal('msg', 1).nonce);
  });
  it('rejects replays and old counters', () => {
    const { ab, ba } = pair();
    const s1 = ab.seal('msg', 1);
    const s2 = ab.seal('msg', 2);
    ba.open('msg', s2);
    expect(() => ba.open('msg', s2)).toThrow(ReplayError);
    expect(() => ba.open('msg', s1)).toThrow(ReplayError);
  });
  it('rejects tampering and wrong keys', () => {
    const { ab, ba } = pair();
    const s = ab.seal('msg', 1);
    const bad = { ...s, ciphertext: s.ciphertext.slice(0, -2) + 'AA' };
    expect(() => ba.open('msg', bad)).toThrow(DecryptError);
    const eve = generateKeyPair();
    const c = new SecureChannel(eve.secretKey, pair().a.publicKey);
    expect(() => c.open('msg', s)).toThrow(DecryptError);
  });
  it('binds envelope kind', () => {
    const { ab, ba } = pair();
    const s = ab.seal('risky', 1);
    expect(() => ba.open('msg', s)).toThrow(DecryptError);
  });
  it('both sides compute the same fingerprint code', () => {
    const { a, b } = pair();
    expect(fingerprintCode(a.publicKey, b.publicKey)).toBe(fingerprintCode(b.publicKey, a.publicKey));
    expect(fingerprintCode(a.publicKey, b.publicKey)).toMatch(/^\d{4}$/);
  });
});

describe('protocol', () => {
  it('validates phone messages', () => {
    expect(PhoneMsg.safeParse({ t: 'git.push', reqId: 'r', projectId: 'p' }).success).toBe(true);
    expect(PhoneMsg.safeParse({ t: 'term.resize', projectId: 'p', cols: 1, rows: 1 }).success).toBe(false);
    expect(PhoneMsg.safeParse({ t: 'nope' }).success).toBe(false);
  });
  it('classifies risky messages', () => {
    expect(isRisky({ t: 'git.push', reqId: 'r', projectId: 'p' })).toBe(true);
    expect(isRisky({ t: 'term.input', projectId: 'p', data: '1' })).toBe(true);
    expect(isRisky({ t: 'term.input', projectId: 'p', data: 'hello' })).toBe(false);
    expect(isRisky({ t: 'git.status', reqId: 'r', projectId: 'p' })).toBe(false);
  });
  it('round-trips pair url', () => {
    const key = generateKeyPair().publicKey;
    const url = buildPairUrl('https://x.test/', { code: 'ABC123', agentPublicKey: key });
    expect(parsePairHash(new URL(url).hash)).toEqual({ code: 'ABC123', agentPublicKey: key });
    expect(parsePairHash('#bad')).toBeNull();
  });
  it('rejects oversized envelope fields', () => {
    expect(Envelope.safeParse({ to: 'a', from: 'b', kind: 'msg', nonce: 'n', ciphertext: 'x'.repeat(500_000) }).success).toBe(false);
  });
});
