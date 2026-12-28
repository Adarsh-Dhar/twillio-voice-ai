import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export interface PushState {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  busy: boolean;
}

/**
 * Browser push registration. The service worker (/sw.js) must already be
 * registered; enabling push requests Notification permission, subscribes via
 * PushManager with the server's VAPID key and stores the subscription.
 */
export function usePushNotifications() {
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  const [state, setState] = useState<PushState>({
    supported,
    permission: supported ? Notification.permission : 'unsupported',
    subscribed: false,
    busy: false,
  });

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js')
        ?? await navigator.serviceWorker.register('/sw.js');
      const sub = await reg.pushManager.getSubscription();
      setState((s) => ({ ...s, subscribed: !!sub, permission: Notification.permission }));
    } catch {
      /* ignore */
    }
  }, [supported]);

  useEffect(() => { void refresh(); }, [refresh]);

  const enable = useCallback(async () => {
    if (!supported) return false;
    setState((s) => ({ ...s, busy: true }));
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState((s) => ({ ...s, busy: false, permission }));
        return false;
      }
      const reg = await navigator.serviceWorker.getRegistration('/sw.js')
        ?? await navigator.serviceWorker.register('/sw.js');
      const keyRes = await apiFetch(`${API_BASE_URL}/notifications/vapid-public-key`);
      if (!keyRes.ok) return false;
      const { key } = await keyRes.json();
      if (!key) return false;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key),
      });
      const res = await apiFetch(`${API_BASE_URL}/notifications/push-subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
      if (!res.ok) return false;
      await refresh();
      return true;
    } finally {
      setState((s) => ({ ...s, busy: false, permission: Notification.permission }));
    }
  }, [supported, refresh]);

  const disable = useCallback(async () => {
    if (!supported) return;
    setState((s) => ({ ...s, busy: true }));
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await apiFetch(`${API_BASE_URL}/notifications/push-subscriptions`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        await sub.unsubscribe().catch(() => {});
      }
      await refresh();
    } finally {
      setState((s) => ({ ...s, busy: false }));
    }
  }, [supported, refresh]);

  return { ...state, enable, disable };
}
