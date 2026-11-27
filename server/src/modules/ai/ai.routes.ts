import type { FastifyInstance } from 'fastify';
import { getAiUsage } from '../../services/ai-budget.service.js';
import { aiOptionsSchema, AiError } from '../../services/ai-provider.service.js';
import { generateAiJson } from '../../services/ai-generation.service.js';
import { errorResponse, successResponse } from '../../utils/apiResponse.js';

export async function aiRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate);
  app.get('/usage', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try { return successResponse(await getAiUsage(request.user.userId)); }
    catch { return reply.status(503).send(errorResponse('AI usage information is temporarily unavailable.')); }
  });
  app.post<{ Body: unknown }>('/test', {
    preHandler: [app.rateLimit({ keyPrefix: 'ai-test', max: 10, windowSeconds: 3600 })]
  }, async (request, reply) => {
    const parsed = aiOptionsSchema.safeParse(request.body);
    if (!parsed.success || parsed.data.mode !== 'byok') {
      return reply.status(400).send(errorResponse('Enter valid BYOK provider settings.'));
    }
    try {
      await generateAiJson(request.user.userId, parsed.data, 'Return only JSON.', 'Return {"ok":true}.', 128);
      return successResponse({ connected: true });
    } catch (error) {
      return reply.status(error instanceof AiError ? error.statusCode : 502).send(errorResponse(
        error instanceof AiError ? error.message : 'Provider connection test failed.'));
    }
  });
}
