import type Redis from 'ioredis';
import { cryptoService } from './crypto.service.js';
import { env } from '../config/env.js';

export interface DeletionAccount {
  id: string; email: string; encryptedGoogleToken: string | null;
  encryptedGithubToken: string | null; googleWatchExpiry: Date | null;
}
const queueName = 'gmail-ingest-queue';
function escapeGlob(value: string) { return value.replace(/[\\*?[\]]/g, '\\$&'); }

/** One-time, owner-scoped cleanup only. No workers or polling are allocated. */
export async function clearAccountRedis(redis: Redis, userId: string, email: string): Promise<void> {
  const prefixes = [...new Set([email, email.toLowerCase()])].map(value => `gmail-${value}-`);
  const ids = new Set<string>();
  for (const prefix of prefixes) {
    let cursor = '0'; let pages = 0;
    do {
      const result = await redis.scan(cursor, 'MATCH', `bull:${queueName}:${escapeGlob(prefix)}*`, 'COUNT', 100);
      cursor = result[0];
      for (const key of result[1]) {
        const id = key.slice(`bull:${queueName}:`.length);
        if (/^\d+$/.test(id.slice(prefix.length))) ids.add(id);
      }
      if (++pages > 200) throw new Error('Queue cleanup requires another attempt.');
    } while (cursor !== '0');
  }
  if (ids.size) {
    const { Queue, Job } = require('bullmq') as typeof import('bullmq');
    const queue = new Queue(queueName, { connection: redis });
    try {
      for (const id of ids) {
        const job = await Job.fromId<{ emailAddress?: string }>(queue, id);
        if (job && job.data.emailAddress?.toLowerCase() !== email.toLowerCase()) throw new Error('Queue ownership could not be verified.');
        if (job) await job.remove();
      }
    } finally { await queue.close(); }
  }
  // Removed-job events and retained legacy events can contain email-based job IDs.
  const eventKey = `bull:${queueName}:events`;
  let start = '-';
  for (let page = 0; page < 200; page++) {
    const events = await redis.xrange(eventKey, start, '+', 'COUNT', 100);
    const owned = events.filter(([, fields]) => {
      const position = fields.indexOf('jobId');
      const id = position >= 0 ? fields[position + 1] : '';
      return prefixes.some(prefix => id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length)));
    }).map(([id]) => id);
    if (owned.length) await redis.xdel(eventKey, ...owned);
    if (events.length < 100) break;
    start = '(' + events[events.length - 1][0];
    if (page === 199) throw new Error('Event cleanup requires another attempt.');
  }
  for (const prefix of ['auth:exchange:', 'auth:oauth-state:', 'auth:delete-proof:']) {
    let cursor = '0'; let pages = 0;
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
      cursor = next;
      for (const key of keys) {
        const value = await redis.get(key);
        let owner = prefix === 'auth:delete-proof:' ? value : null;
        if (!owner) try { owner = (JSON.parse(value || 'null') as { userId?: string } | null)?.userId || null; } catch { /* Ordinary provider-only states have no account data. */ }
        if (owner === userId) await redis.del(key);
      }
      if (++pages > 200) throw new Error('Authentication cleanup requires another attempt.');
    } while (cursor !== '0');
  }
  await redis.del(`lock:sync:${userId}`, ...['gmail-sync', 'ai-test', 'resume-parse', 'followup-draft', 'notification-test', 'account-delete', 'reauth-delete']
    .map(prefix => `rate-limit:${prefix}:${userId}`));
}

/** Provider revocation is best effort; credentials are always removed from our DB. */
export async function revokeAccountProviders(account: DeletionAccount): Promise<boolean> {
  let incomplete = false;
  if (account.encryptedGoogleToken) {
    try {
      const token = cryptoService.decrypt(account.encryptedGoogleToken);
      if (account.googleWatchExpiry) {
        try {
          const refreshed = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(10_000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
              client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: token }) });
          const data = await refreshed.json() as { access_token?: string };
          if (refreshed.ok && data.access_token) await fetch('https://gmail.googleapis.com/gmail/v1/users/me/stop', {
            method: 'POST', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${data.access_token}` } });
        } catch { /* Revocation below also removes our authorization. */ }
      }
      const revoked = await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) });
      if (!revoked.ok && revoked.status !== 400) incomplete = true;
    } catch { incomplete = true; }
  }
  if (account.encryptedGithubToken) {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return true;
    try {
      const revoked = await fetch(`https://api.github.com/applications/${encodeURIComponent(env.GITHUB_CLIENT_ID)}/grant`, {
        method: 'DELETE', signal: AbortSignal.timeout(10_000), headers: {
          Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'ApplyTrack-App',
          Authorization: `Basic ${Buffer.from(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`).toString('base64')}`
        }, body: JSON.stringify({ access_token: cryptoService.decrypt(account.encryptedGithubToken) }) });
      if (!revoked.ok && revoked.status !== 404) incomplete = true;
    } catch { incomplete = true; }
  }
  return incomplete;
}
