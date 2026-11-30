/**
 * Applications Module Routes
 * Protected endpoints for Kanban cards, timeline tracking, and stage transitions
 */
import { FastifyInstance } from 'fastify';
import { applicationsController } from './applications.controller.js';
import { gmailReviewController } from './gmail-review.controller.js';
import {
  createApplicationSchema,
  updateStatusSchema,
  updateApplicationSchema,
  filterApplicationsSchema,
  getByIdSchema,
  batchArchiveSchema
} from './applications.schemas.js';

export async function applicationRoutes(fastify: FastifyInstance): Promise<void> {
  // All application endpoints require valid JWT authentication
  fastify.addHook('preHandler', fastify.authenticate);
  fastify.get('/gmail-review', gmailReviewController.list);
  fastify.post('/gmail-review/:messageId', gmailReviewController.resolve);

  // List applications (with filter/search query support)
  fastify.get('/', { schema: filterApplicationsSchema }, applicationsController.list.bind(applicationsController));

  // Get Kanban stage metrics (counts per stage)
  fastify.get('/metrics', applicationsController.getMetrics.bind(applicationsController));

  // Get single application with timeline
  fastify.get('/:id', { schema: getByIdSchema }, applicationsController.getById.bind(applicationsController));

  // Create new application
  fastify.post('/', { schema: createApplicationSchema }, applicationsController.create.bind(applicationsController));

  // Update stage status (Kanban drag-and-drop)
  fastify.patch('/:id/status', { schema: updateStatusSchema }, applicationsController.updateStatus.bind(applicationsController));

  // Update application metadata
  fastify.patch('/:id', { schema: updateApplicationSchema }, applicationsController.update.bind(applicationsController));

  // Soft-delete application (isArchived = true)
  fastify.delete('/:id', { schema: getByIdSchema }, applicationsController.archive.bind(applicationsController));

  // Batch soft-delete applications
  fastify.post('/batch-delete', { schema: batchArchiveSchema }, applicationsController.batchArchive.bind(applicationsController));

  // On-demand Gmail Sync (Indeed, Naukri, LinkedIn, cold emails)
  // Automatic attempts are gated atomically in PostgreSQL before touching Redis or Gmail.
  fastify.post('/sync-gmail/auto', applicationsController.syncGmail.bind(applicationsController));
  fastify.post(
    '/sync-gmail',
    { preHandler: [fastify.rateLimit({ keyPrefix: 'gmail-sync', max: 5, windowSeconds: 300 })] },
    applicationsController.syncGmail.bind(applicationsController)
  );
}

export default applicationRoutes;
