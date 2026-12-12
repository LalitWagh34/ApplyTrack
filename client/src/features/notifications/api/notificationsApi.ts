/**
 * Notifications API & Web Push Client Helper
 * Manages browser PushManager registration, VAPID key exchange, and test alerts
 */
import { API_ENDPOINTS } from '../../../config/api.config.js';

const API_BASE = API_ENDPOINTS.NOTIFICATIONS;

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function bounded<Value>(promise: Promise<Value>, ms = 8_000): Promise<Value> {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Browser notification setup timed out. Try again.')), ms); })]); }
  finally { clearTimeout(timer!); }
}
async function request(path: string, init: RequestInit = {}): Promise<{ data?: { publicKey?: string; subscribed?: boolean }; message?: string }> {
  const token = localStorage.getItem('applytrack_token');
  const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(API_BASE + path, { ...init, headers: getAuthHeaders(), signal: controller.signal });
    const json = await response.json().catch(() => ({})) as { data?: { publicKey?: string; subscribed?: boolean }; message?: string; error?: string };
    if (token !== localStorage.getItem('applytrack_token')) throw new Error('Account changed. Notification setup was not applied.');
    if (!response.ok) throw new Error(json.message || json.error || 'Notification request failed. Please try again.');
    return json;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The notification request timed out. Please try again.');
    throw error;
  } finally { clearTimeout(timeout); }
}
export const notificationsApi = {
  isSupported(): boolean { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; },
  getPermission(): NotificationPermission { return 'Notification' in window ? Notification.permission : 'denied'; },
  async isSubscribed(): Promise<boolean> {
    if (!this.isSupported() || this.getPermission() !== 'granted') return false;
    try {
      const registration = await bounded(navigator.serviceWorker.getRegistration(), 3_000);
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) return false;
      const status = await request('/status', { method: 'POST', body: JSON.stringify({ endpoint: subscription.endpoint, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
      if (status.data?.subscribed === true) return true;
      // Do not retain another account's push channel on this shared browser.
      if (status.data?.subscribed === false) await subscription.unsubscribe();
      return false;
    }
    catch { return false; }
  },
  async getPublicKey(): Promise<string> {
    const json = await request('/vapid-key');
    if (!json.data?.publicKey) throw new Error('Push delivery is not configured on the server. Notifications remain disabled.');
    return json.data.publicKey;
  },
  async subscribe(): Promise<boolean> {
    if (!this.isSupported()) throw new Error('Push notifications are unavailable in this browser.');
    const token = localStorage.getItem('applytrack_token');
    const check = () => { if (!token || token !== localStorage.getItem('applytrack_token')) throw new Error('Account changed. Try enabling notifications again.'); };
    if (await Notification.requestPermission() !== 'granted') throw new Error('Allow notifications in your browser settings to continue.');
    check();
    const publicKey = await this.getPublicKey(); check();
    await bounded(navigator.serviceWorker.register('/sw.js')); check();
    const registration = await bounded(navigator.serviceWorker.ready); check();
    const existing = await registration.pushManager.getSubscription();
    if (existing) await existing.unsubscribe();
    const subscription = await bounded(registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource }));
    try { check(); await request('/subscribe', { method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }) }); }
    catch (error) { await subscription.unsubscribe().catch(() => false); throw error; }
    return true;
  },
  async unsubscribe(): Promise<void> {
    if (!this.isSupported()) return;
    const token = localStorage.getItem('applytrack_token');
    const registration = await bounded(navigator.serviceWorker.getRegistration());
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return;
    if (token !== localStorage.getItem('applytrack_token')) throw new Error('Account changed. Try disabling notifications again.');
    await request('/unsubscribe', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
    if (token !== localStorage.getItem('applytrack_token')) return;
    if (!await subscription.unsubscribe()) throw new Error('Server alerts were disabled, but browser cleanup needs another attempt.');
  },
  async sendTestPush(): Promise<string> {
    if (!this.isSupported() || this.getPermission() !== 'granted' || !await this.isSubscribed()) throw new Error('Enable notifications on this device before testing.');
    const registration = await bounded(navigator.serviceWorker.getRegistration());
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) throw new Error('Enable notifications on this device before testing.');
    const json = await request('/test', { method: 'POST', body: JSON.stringify({ endpoint: subscription.endpoint }) });
    return json.message || 'The push service accepted your test. Check this device for delivery.';
  }
};
export default notificationsApi;
