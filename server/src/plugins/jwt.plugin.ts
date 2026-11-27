/**
 * JWT Authentication Fastify Plugin
 * Configures @fastify/jwt and exports authenticate route guard
 */
import fp from 'fastify-plugin';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import { env } from '../config/env.js';
import { prisma } from '@applytrack/database';

async function jwtPlugin(fastify: FastifyInstance): Promise<void> {
  await fastify.register(fastifyJwt, {
    secret: env.JWT_SECRET,
    sign: {
      expiresIn: env.JWT_EXPIRES_IN
    }
  });

  // Pre-handler hook to protect private routes
  fastify.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.status(401).send({
        success: false,
        error: 'Unauthorized: Invalid or expired authentication token'
      });
    }
    try {
      const account = await prisma.user.findUnique({ where: { id: request.user.userId },
        select: { id: true, isArchived: true, deletionRequestedAt: true } });
      if (!account) return reply.status(401).send({ success: false, code: 'ACCOUNT_DELETED', error: 'This account no longer exists.' });
      if (account.deletionRequestedAt && request.routeOptions.config.allowDuringAccountDeletion) return;
      if (account.isArchived || account.deletionRequestedAt) {
        return reply.status(403).send({ success: false, code: 'ACCOUNT_DELETION_PENDING', error: 'Account deletion is in progress.' });
      }
    } catch {
      return reply.status(503).send({ success: false, error: 'Unable to verify your account right now. Please retry.' });
    }
  });
}

export default fp(jwtPlugin, {
  name: 'jwt-plugin'
});
