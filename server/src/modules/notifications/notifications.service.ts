/**
 * Notifications Business Logic & Web Push Dispatch
 * Handles VAPID configuration, client subscription storage, and Web Push delivery
 */
import webpush from 'web-push';
import { prisma, Prisma } from '@applytrack/database';
import { env } from '../../config/env.js';
import { isTrustedPushEndpoint, pushSubscriptionSchema, PushError } from './notifications.schemas.js';
import { validTimeZone } from '../../services/deadline-time.js';

export interface PushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  badge?: string;
  icon?: string;
  tag?: string;
}

export class NotificationsService {
  private publicKey: string = '';
  private privateKey: string = '';
  private subject: string = 'mailto:support@applytrack.dev';

  constructor() {
    this.publicKey = env.VAPID_PUBLIC_KEY || '';
    this.privateKey = env.VAPID_PRIVATE_KEY || '';
    this.subject = env.VAPID_SUBJECT || 'mailto:support@applytrack.dev';

    let keysLoaded = false;
    if (this.publicKey && this.privateKey) {
      try {
        webpush.setVapidDetails(
          this.subject,
          this.publicKey,
          this.privateKey
        );
        keysLoaded = true;
      } catch (err) {
        console.warn('[WebPush] Push is disabled until stable, valid VAPID keys are configured.');
      }
    }

    // Stable configured keys are required; rotating keys on restart invalidates devices.
    if (!keysLoaded) { this.publicKey = ''; this.privateKey = ''; }
  }

  /**
   * Returns the public VAPID key so client browser can subscribe to push manager
   */
  public getPublicKey(): string {
    return this.publicKey;
  }
  public async isSubscribed(userId: string, endpoint: string): Promise<boolean> {
    const subscription = await prisma.pushSubscription.findUnique({ where: { endpoint }, select: { userId: true, keys: true } });
    return Boolean(subscription?.userId === userId && pushSubscriptionSchema.safeParse({ endpoint, keys: subscription.keys }).success);
  }

  /**
   * Saves or updates a browser Web Push subscription for a user
   */
  public async saveSubscription(userId: string, subscription: webpush.PushSubscription) {
    subscription = pushSubscriptionSchema.parse(subscription);
    const existing = await prisma.pushSubscription.findUnique({
      where: { endpoint: subscription.endpoint }, select: { userId: true, keys: true }
    });

    if (existing) {
      if (existing.userId !== userId) throw new PushError('This subscription belongs to another account. Reset notifications on this browser.', 409);
      return prisma.pushSubscription.update({
        select: { id: true, userId: true, endpoint: true, keys: true },
        where: { endpoint: subscription.endpoint },
        data: {
          userId,
          keys: subscription.keys as unknown as Prisma.InputJsonObject
        }
      });
    }

    return prisma.pushSubscription.create({
      select: { id: true, userId: true, endpoint: true, keys: true },
      data: {
        userId,
        endpoint: subscription.endpoint,
        keys: subscription.keys as unknown as Prisma.InputJsonObject
      }
    });
  }

  /**
   * Removes a subscription when user revokes permissions
   */
  public async removeSubscription(userId: string, endpoint: string) {
    await prisma.pushSubscription.updateMany({ where: { endpoint, userId }, data: { keys: { disabled: true } } });
  }

  /**
   * Dispatches push notification to all active devices/browsers of a specific user
   */
  public async sendPushToUser(
    userId: string,
    payload: PushNotificationPayload,
    endpoint?: string
  ): Promise<{ sent: number; failed: number; total: number; errorDetails?: string }> {
    if (!this.publicKey || !this.privateKey) {
      return { sent: 0, failed: 0, total: 0, errorDetails: 'VAPID keys not configured' };
    }

    const account = await prisma.user.findUnique({ where: { id: userId, isArchived: false, deletionRequestedAt: null }, select: { preferences: true } });
    const preferences = account?.preferences as Record<string, unknown> | null;
    if (!account || preferences?.notificationsEnabled === false) return { sent: 0, failed: 0, total: 0, errorDetails: 'DISABLED' };

    const subscriptions = await prisma.pushSubscription.findMany({
      where: { userId, ...(endpoint && { endpoint }) }, select: { endpoint: true, keys: true }
    });

    if (subscriptions.length === 0) {
      return { sent: 0, failed: 0, total: 0, errorDetails: 'NO_SUBSCRIPTIONS' };
    }

    let sent = 0;
    let failed = 0;
    let lastError = '';

    const notificationString = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/',
      icon: payload.icon || '/icon.svg',
      badge: payload.badge || '/icon.svg',
      tag: payload.tag || 'applytrack-alert'
    });

    for (const sub of subscriptions) {
      if (!isTrustedPushEndpoint(sub.endpoint) || !pushSubscriptionSchema.safeParse({ endpoint: sub.endpoint, keys: sub.keys }).success) continue;
      try {
        const pushSub: webpush.PushSubscription = {
          endpoint: sub.endpoint,
          keys: sub.keys as unknown as webpush.PushSubscription['keys']
        };

        await webpush.sendNotification(pushSub, notificationString, { timeout: 10_000 });
        sent++;
      } catch (err: unknown) {
        failed++;
        const status = err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 0;
        lastError = 'Push delivery failed';
        // If device token has expired (404/410 Gone), prune from database
        if (status === 404 || status === 410) {
          await this.removeSubscription(userId, sub.endpoint);
        }
      }
    }

    return { sent, failed, total: subscriptions.length, errorDetails: lastError || undefined };
  }

  public async saveTimeZone(userId: string, endpoint: string, timeZone: unknown): Promise<void> {
    if (!env.DEADLINE_CRON_SECRET) return;
    if (!validTimeZone(timeZone)) return;
    await prisma.pushSubscription.updateMany({ where: { userId, endpoint }, data: { timeZone } });
  }
}

export const notificationsService = new NotificationsService();
export default notificationsService;
