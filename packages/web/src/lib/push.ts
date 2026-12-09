import { api } from './api';

export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const b64ToU8 = (s: string) => { const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(p), (c) => c.charCodeAt(0)); };

/** Called only from a button tap: asks permission, subscribes, and registers the subscription with the relay. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('This browser does not support push notifications.');
  if (isIos() && !isStandalone()) throw new Error('On iPhone, first add this app to your Home Screen (Share → Add to Home Screen), then open it from there.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications were not allowed.');
  const reg = await navigator.serviceWorker.ready;
  const { vapidPublicKey } = await api<{ vapidPublicKey?: string }>('/api/config');
  if (!vapidPublicKey) throw new Error('The server has no push keys configured.');
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(vapidPublicKey) as BufferSource }));
  await api('/api/push/subscribe', 'POST', { subscription: sub.toJSON() });
}
export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  await api('/api/push/unsubscribe', 'POST', {});
}
export const pushState = (): string => (pushSupported() ? Notification.permission : 'unsupported');
