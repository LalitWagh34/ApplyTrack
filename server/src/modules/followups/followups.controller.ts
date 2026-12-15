/**
 * Follow-Ups Controller
 * Handles HTTP requests for pending radar alerts, 1-click draft generation, and follow-up logging
 */
import { FastifyReply, FastifyRequest } from 'fastify';
import { followUpsService } from './followups.service.js';
import { GenerateDraftRequest } from './followups.types.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import { AiError, aiOptionsSchema } from '../../services/ai-provider.service.js';

export class FollowUpsController {
  /**
   * Get all applications currently pending follow-up for logged-in user
   */
  public async getPending(request: FastifyRequest, reply: FastifyReply) {
    const userId = request.user.userId;
    const pending = await followUpsService.getPendingFollowUps(userId);
    return reply.send(successResponse(pending));
  }

  /**
   * Generate 1-click tailored email draft
   */
  public async generateDraft(
    request: FastifyRequest<{ Params: { id: string }; Body: GenerateDraftRequest }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const tone = request.body?.tone || 'polite_nudge';

    const options = aiOptionsSchema.safeParse(request.body?.ai || { mode: 'free' });
    if (!options.success) return reply.status(400).send(errorResponse('Invalid AI provider settings.'));
    let draft: Awaited<ReturnType<typeof followUpsService.generateContextualDraft>>;
    try {
      draft = await followUpsService.generateContextualDraft(userId, request.params.id, tone, options.data);
    } catch (error) {
      return reply.status(error instanceof AiError ? error.statusCode : 502).send(errorResponse(
        error instanceof AiError ? error.message : 'Provider could not generate a valid draft. Check your AI settings.'));
    }

    if (!draft) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(draft));
  }

  /**
   * Dismiss or snooze a follow-up reminder
   */
  public async dismiss(
    request: FastifyRequest<{ Params: { id: string }; Body: { snoozeDays?: number; expectedVersion?: number } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const snoozeDays = request.body?.snoozeDays || 7;

    let result: Awaited<ReturnType<typeof followUpsService.dismissReminder>>;
    try { result = await followUpsService.dismissReminder(userId, request.params.id, snoozeDays, request.body?.expectedVersion); }
    catch (error) {
      if (error instanceof AiError) return reply.status(error.statusCode).send(errorResponse(error.message));
      throw error;
    }

    if (!result) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(result, `Follow-up reminder snoozed by ${snoozeDays} days`));
  }

  /**
   * Log that user has sent a follow-up email
   */
  public async markSent(
    request: FastifyRequest<{ Params: { id: string }; Body: { draftBody?: string; requestId: string; expectedFollowUpCount: number; expectedVersion?: number } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    let result: Awaited<ReturnType<typeof followUpsService.logFollowUpSent>>;
    try {
      result = await followUpsService.logFollowUpSent(userId, request.params.id, request.body.requestId, request.body.expectedFollowUpCount, request.body.draftBody, request.body.expectedVersion);
    } catch (error) {
      if (error instanceof AiError) return reply.status(error.statusCode).send(errorResponse(error.message));
      throw error;
    }

    if (!result) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(result, 'Follow-up successfully logged'));
  }
}

export const followUpsController = new FollowUpsController();
export default followUpsController;
