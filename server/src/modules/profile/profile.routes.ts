/**
 * Profile Routes
 * Endpoints for AI Context profile management and resume parsing
 */
import { FastifyInstance } from 'fastify';
import { profileController } from './profile.controller.js';
import { ParseResumeRequest } from './profile.types.js';

export async function profileRoutes(fastify: FastifyInstance): Promise<void> {
  // Requires valid user authentication
  fastify.addHook('preHandler', fastify.authenticate);

  // Get profile & preferences
  fastify.delete<{ Body: { userId?: string; email?: string; confirmation?: string } }>('/account', { config: { allowDuringAccountDeletion: true },
    preHandler: [fastify.rateLimit({ keyPrefix: 'account-delete', max: 3, windowSeconds: 600 })]
  }, profileController.deleteAccount.bind(profileController));
  fastify.get('/', profileController.getProfile.bind(profileController));
  fastify.get('/provider-photo', { preHandler: [fastify.rateLimit({ keyPrefix: 'profile-photo', max: 10, windowSeconds: 3600 })] }, profileController.providerPhoto.bind(profileController));

  // Upload & parse PDF resume with Groq
  fastify.post<{ Body: ParseResumeRequest }>(
    '/resume',
    { preHandler: [fastify.rateLimit({ keyPrefix: 'resume-parse', max: 10, windowSeconds: 3600 })] },
    profileController.parseResume.bind(profileController)
  );

  // Update profile & preferences
  fastify.put('/', profileController.updateProfile.bind(profileController));
}

export default profileRoutes;
