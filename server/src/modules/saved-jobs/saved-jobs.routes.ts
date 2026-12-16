import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { savedJobsService, SavedJobError } from './saved-jobs.service.js';
import { savedJobCreateSchema, savedJobUpdateSchema, savedJobApplySchema, savedJobLinkSchema } from './saved-jobs.schemas.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import { jobPreviewService, JobPreviewError } from './job-preview.service.js';
import { jobAiPreviewService } from './job-ai-preview.js';
import { AiError } from '../../services/ai-provider.service.js';

const params = z.object({ id: z.string().uuid() });
async function respond(reply: FastifyReply, operation: () => Promise<unknown>) {
  reply.header('cache-control', 'no-store');
  try { return reply.send(successResponse(await operation())); }
  catch (error) {
    if (error instanceof z.ZodError) return reply.status(400).send(errorResponse(error.errors[0]?.message || 'Check the job details.'));
    if (error instanceof SavedJobError) return reply.status(error.statusCode).send({ ...errorResponse(error.message), matches: error.matches });
    if (error instanceof JobPreviewError) return reply.status(error.statusCode).send(errorResponse(error.message));
    if (error instanceof AiError) return reply.status(error.statusCode).send(errorResponse(error.message));
    return reply.status(503).send(errorResponse('Saved Jobs is unavailable right now. Please try again.'));
  }
}
export async function savedJobRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', app.authenticate);
  app.get('/', (request, reply) => respond(reply, () => savedJobsService.list(request.user.userId)));
  app.get('/export', (request, reply) => respond(reply, () => savedJobsService.export(request.user.userId)));
  app.post('/preview', { bodyLimit: 4096 }, (request, reply) => respond(reply, () => {
    const body = z.object({ jobUrl: z.string().trim().url().max(2048) }).strict().parse(request.body);
    return jobPreviewService.preview(request.user.userId, body.jobUrl);
  }));
  app.post('/preview/ai', { bodyLimit: 100000 }, (request, reply) => respond(reply, () => jobAiPreviewService.preview(request.user.userId, request.body)));
  app.get<{ Params: { id: string } }>('/:id', (request, reply) => respond(reply, () => savedJobsService.get(request.user.userId, params.parse(request.params).id)));
  app.post('/', (request, reply) => respond(reply, () => savedJobsService.create(request.user.userId, savedJobCreateSchema.parse(request.body))));
  app.patch<{ Params: { id: string } }>('/:id', (request, reply) => respond(reply, () => savedJobsService.update(request.user.userId, params.parse(request.params).id, savedJobUpdateSchema.parse(request.body))));
  app.delete<{ Params: { id: string } }>('/:id', (request, reply) => respond(reply, () => savedJobsService.archive(request.user.userId, params.parse(request.params).id)));
  app.post<{ Params: { id: string } }>('/:id/apply', (request, reply) => respond(reply, () => {
    const body = savedJobApplySchema.parse(request.body);
    return savedJobsService.apply(request.user.userId, params.parse(request.params).id, body.appliedDate, body.allowDuplicate);
  }));
  app.post<{ Params: { id: string } }>('/:id/link', (request, reply) => respond(reply, () => {
    const body = savedJobLinkSchema.parse(request.body);
    return savedJobsService.apply(request.user.userId, params.parse(request.params).id, '', false, body.applicationId);
  }));
}
