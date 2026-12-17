// This phone's alerts, from the browser's side.

export const alertsSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const isIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

/** Opened from the home screen icon rather than a browser tab. */
export const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

async function subscription() {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export const alertsOn = async () => alertsSupported() && Notification.permission === 'granted' && !!(await subscription());

/** The server's key, or null when alerts are not set up there. */
export async function alertsKey(): Promise<string | null> {
  const res = await fetch('/api/team/push');
  return res.ok ? ((await res.json()).publicKey ?? null) : null;
}

function keyBytes(key: string) {
  const base64 = (key + '='.repeat((4 - (key.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Must run from a tap: phones only ask permission then. */
export async function turnAlertsOn(publicKey: string): Promise<boolean> {
  if ((await Notification.requestPermission()) !== 'granted') return false;
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const made = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
  const res = await fetch('/api/team/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(made.toJSON()),
  });
  if (!res.ok) await made.unsubscribe();
  return res.ok;
}

/** On sign out, so the next person on this phone does not get these chats. */
export async function turnAlertsOff(): Promise<void> {
  if (!alertsSupported()) return;
  const current = await subscription();
  if (!current) return;
  await fetch('/api/team/push', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: current.endpoint }),
  }).catch(() => {});
  await current.unsubscribe();
}
