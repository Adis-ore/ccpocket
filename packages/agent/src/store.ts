import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { configPath, devicePath, home, localPath } from './paths.js';
import { DEFAULT_RELAY } from './brand.js';

function writeJson(path: string, data: unknown, mode: number) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  renameSync(tmp, path);
  try { chmodSync(path, mode); } catch { /* windows */ }
}
function readJson<T>(path: string, schema: z.ZodType<T>): T | null {
  if (!existsSync(path)) return null;
  try { return schema.parse(JSON.parse(readFileSync(path, 'utf8'))); } catch { return null; }
}

// ---- config.json ----
export const Config = z.object({
  relayUrl: z.string().default(DEFAULT_RELAY),
  /** What the phone opens (QR code). Differs from relayUrl in local-relay mode (https://<machine>.<tailnet>.ts.net). */
  publicUrl: z.string().optional(),
  localRelay: z.object({ port: z.number(), origin: z.string() }).optional(),
  savedProjects: z.array(z.string()).default([]),
  genericPush: z.boolean().default(false),
});
export type Config = z.infer<typeof Config>;
export const loadConfig = (): Config => readJson(configPath(), Config) ?? Config.parse({});
export const saveConfig = (c: Config) => writeJson(configPath(), c, 0o600);

// ---- device.json (secrets: 600) ----
export const TrustedPhone = z.object({ id: z.string(), name: z.string(), publicKey: z.string(), recv: z.number().default(0), pairedAt: z.number() });
export type TrustedPhone = z.infer<typeof TrustedPhone>;
export const Device = z.object({
  agentId: z.string(), token: z.string(), name: z.string(), publicKey: z.string(), secretKey: z.string(),
  relayUrl: z.string(), phones: z.array(TrustedPhone).default([]),
});
export type Device = z.infer<typeof Device>;
export const loadDevice = (): Device | null => readJson(devicePath(), Device);
export const saveDevice = (d: Device) => writeJson(devicePath(), d, 0o600);

// ---- local.json (port + token for hooks and the VS Code extension) ----
export const Local = z.object({ port: z.number(), token: z.string(), pid: z.number() });
export type Local = z.infer<typeof Local>;
export const loadLocal = (): Local | null => readJson(localPath(), Local);
export const saveLocal = (l: Local) => writeJson(localPath(), l, 0o600);
export { home };
