import { hostname } from 'node:os';
import { generateKeyPair } from '@ccpocket/shared';
import { relayHttp } from './relay-client.js';
import { loadDevice, saveDevice, type Device } from './store.js';

/** Register this PC with the relay (once). Keys and token are stored in device.json with mode 600. */
export async function ensureDevice(relayUrl: string, name = hostname()): Promise<Device> {
  const existing = loadDevice();
  if (existing && existing.relayUrl === relayUrl) return existing;
  const keys = generateKeyPair();
  const r = await relayHttp<{ agentId: string; token: string }>(relayUrl, 'POST', '/api/agent/register', { body: { name, publicKey: keys.publicKey } });
  const device: Device = { agentId: r.agentId, token: r.token, name, publicKey: keys.publicKey, secretKey: keys.secretKey, relayUrl, phones: [] };
  saveDevice(device);
  return device;
}

/**
 * `ccpocket rotate`: a new key pair for this PC and a new relay token. The relay removes every phone (they pinned the
 * old key in their QR code), so they pair again. The new values exist only after the relay accepted them: if the relay
 * cannot be reached, nothing changes. Returns the new device record; the caller saves it.
 */
export async function rotateDevice(device: Device): Promise<{ next: Device; phones: number }> {
  const keys = generateKeyPair();
  const r = await relayHttp<{ token: string; phones: number }>(device.relayUrl, 'POST', '/api/agent/rotate', { token: device.token, body: { publicKey: keys.publicKey } });
  return { next: { ...device, token: r.token, publicKey: keys.publicKey, secretKey: keys.secretKey, phones: [] }, phones: Math.max(r.phones, device.phones.length) };
}
