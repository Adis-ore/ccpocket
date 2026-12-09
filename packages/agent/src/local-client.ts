import { loadLocal } from './store.js';

/** Call the running service's local API (used by the CLI and hooks). Throws if it is not running. */
export async function localCall<T = unknown>(method: string, path: string, body?: unknown, timeoutMs = 5000): Promise<T> {
  const l = loadLocal();
  if (!l) throw new Error('service is not running');
  const res = await fetch(`http://127.0.0.1:${l.port}${path}`, {
    method, headers: { authorization: `Bearer ${l.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `local api ${res.status}`);
  return json;
}
