import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env.js';

export async function deadlineRoutes(app: FastifyInstance): Promise<void> {
  app.post('/run', async (request, reply) => {
    if (!env.DEADLINE_CRON_SECRET || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
      return reply.status(503).send({ error: 'Deadline delivery is not configured.' });
    }
    const expected = createHash('sha256').update('Bearer ' + env.DEADLINE_CRON_SECRET).digest();
    const supplied = createHash('sha256').update(request.headers.authorization || '').digest();
    if (!timingSafeEqual(expected, supplied)) return reply.status(401).send({ error: 'Unauthorized' });
    const { sendDeadlineNotifications } = await import('../../services/deadline-notifications.js');
    const result = await sendDeadlineNotifications();
    reply.header('cache-control', 'no-store');
    return reply.status(result.failed ? 503 : 200).send(result);
  });
}
