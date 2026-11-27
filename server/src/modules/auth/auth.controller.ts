/**
 * Auth Controller
 * Handles HTTP requests for OAuth redirects, callbacks, and user session inspection
 */
import { FastifyReply, FastifyRequest } from 'fastify';
import { authService } from './auth.service.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import { env } from '../../config/env.js';
import { gmailService } from '../../services/gmail.service.js';

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function buildClientRedirectUrl(pathAndQuery: string): string {
  const base = (env.CLIENT_URL || 'http://localhost:3000')
    .toString()
    .trim()
    .replace(/[\r\n\t\s]+/g, '')
    .replace(/\/+$/, '');
  const cleanPath = pathAndQuery.trim().replace(/[\r\n\t]+/g, '');
  return `${base}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`;
}

export class AuthController {
  /**
   * Redirects to Google OAuth consent screen
   */
  public async googleRedirect(request: FastifyRequest, reply: FastifyReply) {
    try {
      const state = await authService.createOAuthState(request.server.redis, 'google');
      return reply.redirect(authService.getGoogleAuthUrl(state));
    } catch (error) {
      request.log.error({ err: error }, 'Unable to initialize Google OAuth:');
      return reply.redirect(buildClientRedirectUrl('/?error=Unable%20to%20start%20secure%20Google%20login'));
    }
  }

  /**
   * Handles Google OAuth callback
   */
  public async googleCallback(request: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>, reply: FastifyReply) {
    const { code, state, error } = request.query;

    if (error || !code) {
      return reply.redirect(buildClientRedirectUrl(`/?error=${encodeURIComponent(error || 'Missing authorization code from Google')}`));
    }

    try {
      const context = state ? await authService.consumeOAuthContext(request.server.redis, state, 'google') : null;
      if (!context) {
        return reply.redirect(buildClientRedirectUrl('/?error=Invalid%20or%20expired%20Google%20login%20state'));
      }

      const userProfile = await authService.handleGoogleCallback(code, context.userId);
      if (context.userId && userProfile.userId !== context.userId) throw new Error('Reauthentication account mismatch.');
      let watchSetupFailed = false;
      if (env.GMAIL_SYNC_MODE === 'push' && context.purpose !== 'delete') try {
        // Finish persisting watch status before the browser fetches its profile.
        await gmailService.setupWatch(userProfile.userId);
        request.log.info({ userId: userProfile.userId }, 'Gmail watch registered after Google OAuth.');
      } catch (watchError: unknown) {
        watchSetupFailed = true;
        request.log.warn({ err: watchError, userId: userProfile.userId }, 'Gmail watch registration failed after Google OAuth.');
      }
      const exchangeCode = await authService.createAuthExchangeCode(request.server.redis, {
        userId: userProfile.userId,
        email: userProfile.email,
        fullName: userProfile.fullName,
        avatarUrl: userProfile.avatarUrl,
        ...(context.purpose === 'delete' && {
          deletionProof: await authService.createDeletionProof(request.server.redis, userProfile.userId),
          deletionVerifiedAt: Math.floor(Date.now() / 1000)
        })
      });

      return reply.redirect(buildClientRedirectUrl(`/?auth_code=${encodeURIComponent(exchangeCode)}${context.purpose === 'delete' ? '&account_action=delete' : ''}${watchSetupFailed ? '&gmail_watch=failed' : ''}`));
    } catch (error) {
      request.log.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Google callback error:');
      return reply.redirect(buildClientRedirectUrl(`/?error=${encodeURIComponent(getErrorMessage(error, 'Failed to authenticate with Google'))}`));
    }
  }

  /**
   * Redirects to GitHub OAuth authorization
   */
  public async githubRedirect(request: FastifyRequest, reply: FastifyReply) {
    try {
      const state = await authService.createOAuthState(request.server.redis, 'github');
      return reply.redirect(authService.getGitHubAuthUrl(state));
    } catch (error) {
      request.log.error({ err: error }, 'Unable to initialize GitHub OAuth:');
      return reply.redirect(buildClientRedirectUrl('/?error=Unable%20to%20start%20secure%20GitHub%20login'));
    }
  }

  /**
   * Handles GitHub OAuth callback
   */
  public async githubCallback(request: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>, reply: FastifyReply) {
    const { code, state, error } = request.query;

    if (error || !code) {
      return reply.redirect(buildClientRedirectUrl(`/?error=${encodeURIComponent(error || 'Missing authorization code from GitHub')}`));
    }

    try {
      const context = state ? await authService.consumeOAuthContext(request.server.redis, state, 'github') : null;
      if (!context) {
        return reply.redirect(buildClientRedirectUrl('/?error=Invalid%20or%20expired%20GitHub%20login%20state'));
      }

      const userProfile = await authService.handleGitHubCallback(code, context.userId);
      if (context.userId && userProfile.userId !== context.userId) throw new Error('Reauthentication account mismatch.');
      const exchangeCode = await authService.createAuthExchangeCode(request.server.redis, {
        userId: userProfile.userId,
        email: userProfile.email,
        fullName: userProfile.fullName,
        avatarUrl: userProfile.avatarUrl,
        ...(context.purpose === 'delete' && {
          deletionProof: await authService.createDeletionProof(request.server.redis, userProfile.userId),
          deletionVerifiedAt: Math.floor(Date.now() / 1000)
        })
      });

      return reply.redirect(buildClientRedirectUrl(`/?auth_code=${encodeURIComponent(exchangeCode)}${context.purpose === 'delete' ? '&account_action=delete' : ''}`));
    } catch (error) {
      request.log.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'GitHub callback error:');
      return reply.redirect(buildClientRedirectUrl(`/?error=${encodeURIComponent(getErrorMessage(error, 'Failed to authenticate with GitHub'))}`));
    }
  }

  public async exchangeCode(
    request: FastifyRequest<{ Body: { code: string } }>,
    reply: FastifyReply
  ) {
    const sessionPayload = await authService.consumeAuthExchangeCode(request.server.redis, request.body.code);
    if (!sessionPayload || !(await authService.sessionAccountExists(sessionPayload.userId))) {
      return reply.status(401).send(errorResponse('Authentication code is invalid or expired'));
    }

    const token = request.server.jwt.sign(sessionPayload);
    return reply.send(successResponse({ token }, 'Authentication completed successfully'));
  }

  /**
   * Returns authenticated user profile
   */
  public async getMe(request: FastifyRequest, reply: FastifyReply) {
    const profile = await authService.getUserProfile(request.user.userId);

    if (!profile) {
      return reply.status(404).send(errorResponse('User profile not found'));
    }

    return reply.send(successResponse({ ...profile, deletionReady: Boolean(request.user.deletionProof
      && request.user.deletionVerifiedAt && Date.now() / 1000 - request.user.deletionVerifiedAt < 300) }));
  }

  public async reauthenticateForDeletion(request: FastifyRequest<{ Body: { provider?: string } }>, reply: FastifyReply) {
    const provider = request.body?.provider;
    if (provider !== 'google' && provider !== 'github') return reply.status(400).send(errorResponse('Choose a linked sign-in provider.'));
    if (!(await authService.canReauthenticate(request.user.userId, provider))) return reply.status(403).send(errorResponse('That sign-in provider is not linked to your account.'));
    const state = await authService.createOAuthState(request.server.redis, provider, { purpose: 'delete', userId: request.user.userId });
    return reply.send(successResponse({ url: provider === 'google' ? authService.getGoogleAuthUrl(state) : authService.getGitHubAuthUrl(state) }));
  }

  /**
   * Logout session
   */
  public async logout(_request: FastifyRequest, reply: FastifyReply) {
    return reply.send(successResponse({ loggedOut: true }, 'Successfully logged out'));
  }
}

export const authController = new AuthController();
export default authController;
