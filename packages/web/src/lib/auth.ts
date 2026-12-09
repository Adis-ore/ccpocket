import { startAuthentication } from '@simplewebauthn/browser';
import { api } from './api';

/** Unlock the app with a passkey (fingerprint / face / screen lock). Creates a fresh server session. */
export async function unlockWithPasskey(): Promise<{ phoneId: string }> {
  const o = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/api/auth/passkey/options', 'POST', {});
  const response = await startAuthentication({ optionsJSON: o.options });
  return api('/api/auth/passkey/verify', 'POST', { challengeId: o.challengeId, response });
}
export async function unlockWithPassword(phoneId: string, password: string) {
  return api('/api/auth/password', 'POST', { phoneId, password });
}

let stepUpUntil = 0;
export const setStepUpUntil = (t: number) => { stepUpUntil = t; };
/** Fresh passkey check for risky actions (push, pull, approving a prompt). Valid 60 s on the server. */
export async function ensureStepUp(): Promise<void> {
  if (Date.now() < stepUpUntil - 3000) return;
  const o = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/api/auth/step-up/options', 'POST', {});
  const response = await startAuthentication({ optionsJSON: o.options });
  const r = await api<{ validUntil: number }>('/api/auth/step-up', 'POST', { challengeId: o.challengeId, response });
  stepUpUntil = r.validUntil;
}
