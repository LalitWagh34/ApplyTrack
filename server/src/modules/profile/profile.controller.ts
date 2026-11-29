/**
 * Profile Controller
 * HTTP handlers for user profile retrieval, resume parsing, and context updates
 */
import { FastifyReply, FastifyRequest } from 'fastify';
import { profileService } from './profile.service.js';
import { ParseResumeRequest, UpdateProfileRequest } from './profile.types.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import { AiError, aiOptionsSchema } from '../../services/ai-provider.service.js';
import { authService } from '../auth/auth.service.js';
import { AccountDeletionError, deleteConfirmedAccount } from './account-deletion.service.js';
import { z } from 'zod';
import { profileUpdateSchema, resumeSchema, ProfileError } from './profile.schemas.js';
const deleteAccountBody = z.object({ userId: z.string().min(1).max(100), email: z.string().min(1).max(320), confirmation: z.literal('DELETE') }).strict();

export class ProfileController {
  public async providerPhoto(request: FastifyRequest, reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    try { return reply.send(successResponse(await profileService.getProviderPhoto(request.user.userId))); }
    catch (error) { return reply.status(error instanceof ProfileError ? error.statusCode : 502).send(errorResponse(error instanceof ProfileError ? error.message : 'Unable to fetch your login photo. Reconnect the provider and try again.')); }
  }
  public async deleteAccount(request: FastifyRequest<{ Body: { userId?: string; email?: string; confirmation?: string } }>, reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const parsed = deleteAccountBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send(errorResponse('Enter DELETE and the email for this account.'));
    const body = parsed.data;
    const account = await authService.getUserProfile(request.user.userId);
    if (!account || body?.userId !== request.user.userId || body.confirmation !== 'DELETE'
      || body.email?.trim().toLowerCase() !== account.email.toLowerCase()) {
      return reply.status(400).send(errorResponse('Enter DELETE and the email for this account.'));
    }
    const proof = request.user.deletionProof;
    if (!proof || !(await authService.consumeDeletionProof(request.server.redis, proof, request.user.userId))) {
      return reply.status(403).send(errorResponse('Verify your linked account again before deleting.'));
    }
    try { return reply.send(successResponse(await deleteConfirmedAccount(request.user.userId, request.server.redis))); }
    catch (error) {
      return reply.status(error instanceof AccountDeletionError ? error.statusCode : 503).send(errorResponse(
        error instanceof AccountDeletionError ? error.message : 'Deletion could not finish. Verify again to resume cleanup.'));
    }
  }
  /**
   * Get current user profile and AI context
   */
  public async getProfile(request: FastifyRequest, reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const userId = request.user.userId;
    const profile = await profileService.getProfile(userId);

    if (!profile) {
      return reply.status(404).send(errorResponse('User profile not found'));
    }

    return reply.send(successResponse(profile));
  }

  /**
   * Parse PDF resume, extract AI context with Groq, and auto-update preferences
   */
  public async parseResume(
    request: FastifyRequest<{ Body: ParseResumeRequest }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const parsed = resumeSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send(errorResponse('Upload a valid PDF no larger than 5 MB.'));
    const { fileBase64 } = parsed.data;

    if (!fileBase64) {
      return reply.status(400).send(errorResponse('Missing fileBase64 payload'));
    }

    try {
      const options = aiOptionsSchema.safeParse(request.body.ai || { mode: 'free' });
      if (!options.success) return reply.status(400).send(errorResponse('Invalid AI provider settings.'));
      const result = await profileService.parseResume(userId, fileBase64, options.data);
      return reply.send(successResponse(result, 'Resume extracted. Review the suggestions before saving.'));
    } catch (err: unknown) {
      const message = err instanceof AiError || err instanceof ProfileError ? err.message : 'Unable to parse this resume. Check the PDF and AI settings.';
      return reply.status(err instanceof AiError || err instanceof ProfileError ? err.statusCode : 502).send(errorResponse(message));
    }
  }

  /**
   * Update profile details and AI context preferences manually
   */
  public async updateProfile(
    request: FastifyRequest<{ Body: UpdateProfileRequest }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const parsed = profileUpdateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send(errorResponse(parsed.error.issues[0]?.message || 'Invalid profile fields.'));
    const updateData = parsed.data;

    try {
      const updated = await profileService.updateProfile(userId, updateData);
      return reply.send(successResponse(updated, 'Profile updated successfully'));
    } catch (err: unknown) {
      return reply.status(err instanceof ProfileError ? err.statusCode : 503).send(errorResponse(err instanceof ProfileError ? err.message : 'Unable to save your profile. Please try again.'));
    }
  }
}

export const profileController = new ProfileController();
export default profileController;
