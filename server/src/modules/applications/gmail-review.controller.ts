import type { FastifyReply, FastifyRequest } from 'fastify';
import { gmailReviewService, GmailReviewError } from '../../services/gmail-review.service.js';
import { GmailRetrievalError } from '../../services/gmail.service.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';

function failure(error: unknown, reply: FastifyReply) {
  const known = error instanceof GmailReviewError || error instanceof GmailRetrievalError;
  return reply.status(known ? error.statusCode : 503).send(errorResponse(known ? error.message : 'Unable to complete Gmail review right now. Please try again shortly.'));
}
export const gmailReviewController = {
  async list(request: FastifyRequest<{ Querystring: { offset?: string } }>, reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    try { return reply.send(successResponse(await gmailReviewService.list(request.user.userId, Number(request.query.offset || 0)))); }
    catch (error) { return failure(error, reply); }
  },
  async resolve(request: FastifyRequest<{ Params: { messageId: string }; Body: unknown }>, reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    try { return reply.send(successResponse(await gmailReviewService.resolve(request.user.userId, request.params.messageId, request.body))); }
    catch (error) { return failure(error, reply); }
  }
};
