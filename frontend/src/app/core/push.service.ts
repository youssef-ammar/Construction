import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface PushSettings { publicKey: string; traites: boolean; money: boolean }
/** `install`: an iPhone only notifies once the app is on the home screen. */
export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'unsupported';

/** The key as the browser wants it. */
export function keyBytes(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob((base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Notifications on this phone or computer. */
@Injectable({ providedIn: 'root' })
export class PushService {
  private readonly http = inject(HttpClient);

  settings(): Promise<PushSettings> {
    return firstValueFrom(this.http.get<PushSettings>('/api/v1/push'));
  }

  async state(): Promise<PushState> {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'install' : 'unsupported';
    }
    if (Notification.permission === 'denied') return 'blocked';
    return (await this.current()) ? 'on' : 'off';
  }

  /** Must follow a tap: browsers only ask for permission then. */
  async enable(publicKey: string): Promise<PushState> {
    if ((await Notification.requestPermission()) !== 'granted') return this.state();
    await navigator.serviceWorker.register('/sw.js');
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await this.save(subscription);
    return 'on';
  }

  /** Tells the server again who uses this phone, after a sign-in. */
  async refresh(): Promise<void> {
    const subscription = await this.current();
    if (subscription) await this.save(subscription);
  }

  async disable(): Promise<void> {
    const subscription = await this.current();
    if (!subscription) return;
    await firstValueFrom(this.http.post('/api/v1/push/unsubscribe', { endpoint: subscription.endpoint }));
    await subscription.unsubscribe();
  }

  preferences(traites: boolean, money: boolean): Promise<unknown> {
    return firstValueFrom(this.http.put('/api/v1/push/preferences', { traites, money }));
  }

  private async current(): Promise<PushSubscription | null> {
    if (!('serviceWorker' in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration('/');
    return (await registration?.pushManager?.getSubscription()) ?? null;
  }

  private async save(subscription: PushSubscription): Promise<void> {
    const { endpoint, keys } = subscription.toJSON();
    await firstValueFrom(this.http.post('/api/v1/push/subscribe', { endpoint, p256dh: keys!['p256dh'], auth: keys!['auth'] }));
  }
}
