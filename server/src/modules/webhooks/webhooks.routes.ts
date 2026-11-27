/**
 * Webhooks Module Routes
 * Public endpoints for external webhook providers (Google Pub/Sub)
 */
import { FastifyInstance } from 'fastify';
import { webhooksController } from './webhooks.controller.js';
import { env } from '../../config/env.js';

export async function webhookRoutes(fastify: FastifyInstance): Promise<void> {
  // Google Cloud Pub/Sub Push Webhook
  fastify.post(
    '/google-pubsub',
    { preHandler: env.GMAIL_SYNC_MODE === 'push' ? [fastify.rateLimit({ keyPrefix: 'pubsub', max: 600, windowSeconds: 60 })] : [] },
    webhooksController.handleGooglePubSub.bind(webhooksController)
  );
}

export default webhookRoutes;
