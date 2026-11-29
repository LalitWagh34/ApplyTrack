import { z } from 'zod';
export function isTrustedPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (!url.port || url.port === '443') && !url.username && !url.password && !url.hash
      && (['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com'].includes(host)
        || host.endsWith('.notify.windows.com') || host === 'web.push.apple.com' || host.endsWith('.push.apple.com'));
  } catch { return false; }
}
export const pushEndpointSchema = z.string().max(4096).refine(isTrustedPushEndpoint, 'Use a browser-issued push subscription.');
export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}={0,2}$/) }).strict()
}).strict();
export class PushError extends Error { constructor(message: string, public readonly statusCode = 400) { super(message); } }
