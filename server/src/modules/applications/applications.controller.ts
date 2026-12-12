/**
 * Applications Controller
 * Handles HTTP requests for Kanban cards and application lifecycle management
 */
import { FastifyReply, FastifyRequest } from 'fastify';
import { applicationsService } from './applications.service.js';
import { GmailSyncError, syncGmailForUser } from '../../services/gmail-sync.service.js';
import { GmailRetrievalError } from '../../services/gmail.service.js';
import { classifyGmailFailure, gmailFailure } from '../../services/gmail-diagnostics.js';
import {
  CreateApplicationDTO,
  UpdateApplicationDTO,
  ApplicationFilterQuery
} from './applications.types.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';

export class ApplicationsController {
  /**
   * List all applications for logged-in user
   */
  public async list(
    request: FastifyRequest<{ Querystring: ApplicationFilterQuery }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const result = await applicationsService.listApplications(userId, request.query);
    return reply.send(successResponse(result));
  }

  /**
   * Get Kanban column count metrics
   */
  public async getMetrics(request: FastifyRequest, reply: FastifyReply) {
    const userId = request.user.userId;
    const metrics = await applicationsService.getKanbanMetrics(userId);
    return reply.send(successResponse(metrics));
  }

  /**
   * Get application by ID
   */
  public async getById(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const application = await applicationsService.getApplicationById(userId, request.params.id);

    if (!application) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(application));
  }

  /**
   * Create new application card
   */
  public async create(
    request: FastifyRequest<{ Body: CreateApplicationDTO }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const created = await applicationsService.createApplication(userId, request.body);
    return reply.status(201).send(successResponse(created, 'Application created successfully'));
  }

  /**
   * Move card to new Kanban column (Status transition)
   */
  public async updateStatus(
    request: FastifyRequest<{ Params: { id: string }; Body: { status: string } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const updated = await applicationsService.updateStatus(
      userId,
      request.params.id,
      request.body.status
    );

    if (!updated) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(updated, 'Stage updated successfully'));
  }

  /**
   * Update application details
   */
  public async update(
    request: FastifyRequest<{ Params: { id: string }; Body: UpdateApplicationDTO }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    if (request.body.assessmentSubmission || request.body.interviewProgress) {
      const assessment = request.body.assessmentSubmission;
      const result = assessment
        ? await applicationsService.updateAssessmentSubmission(userId, request.params.id, assessment)
        : await applicationsService.updateInterviewProgress(userId, request.params.id, request.body.interviewProgress!);
      if (result.kind === 'missing') return reply.status(404).send(errorResponse('Application not found'));
      if (result.kind === 'wrong-stage') return reply.status(409).send(errorResponse('The application stage changed. Refresh to see its current stage.'));
      if (result.kind === 'not-completed') return reply.status(409).send(errorResponse('Mark the interview completed before scheduling a check-in.'));
      if (result.kind === 'invalid-date') return reply.status(400).send(errorResponse('Choose a valid follow-up date.'));
      return reply.send(successResponse(result.application, assessment ? 'Assessment updated' : 'Interview updated'));
    }
    const updated = await applicationsService.updateApplication(
      userId,
      request.params.id,
      request.body
    );

    if (!updated) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(updated, 'Application updated successfully'));
  }

  /**
   * Soft-delete application
   */
  public async archive(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const result = await applicationsService.archiveApplication(userId, request.params.id);

    if (!result) {
      return reply.status(404).send(errorResponse('Application not found'));
    }

    return reply.send(successResponse(result, 'Application archived successfully'));
  }

  /**
   * Batch soft-delete applications
   */
  public async batchArchive(
    request: FastifyRequest<{ Body: { ids: string[] } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const { ids } = request.body;
    const result = await applicationsService.batchArchiveApplications(userId, ids);
    return reply.send(successResponse(result, `${result.count} application(s) archived successfully`));
  }

  /**
   * On-demand sync of user's Gmail mailbox for recent applications
   * Protected with 60-second Redis Mutex lock to prevent API quota exhaustion
   */
  public async syncGmail(request: FastifyRequest, reply: FastifyReply) {
    try {
      const result = await syncGmailForUser(request.user.userId, request.routeOptions.url?.endsWith('/auto') ? 'auto' : 'manual');
      return reply.send(successResponse(result, result.message));
    } catch (err: unknown) {
      request.log.error({ errorType: err instanceof Error ? err.name : 'unknown' }, 'Gmail on-demand sync error:');
      const message = err instanceof GmailSyncError || err instanceof GmailRetrievalError ? err.message : gmailFailure(classifyGmailFailure(err, 'gmail')).message;
      return reply.status(err instanceof GmailSyncError || err instanceof GmailRetrievalError ? err.statusCode : 500).send(errorResponse(message));
    }
  }
}

export const applicationsController = new ApplicationsController();
export default applicationsController;
