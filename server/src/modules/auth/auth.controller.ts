/**
 * Auth Controller
 * Handles HTTP requests for OAuth redirects, callbacks, and user session inspection
 */
import { FastifyReply, FastifyRequest } from 'fastify';
import { authService } from './auth.service.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import { env } from '../../config/env.js';
import { gmailService } from '../../services/gmail.service.js';
import type { OAuthContext } from './auth.service.js';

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
  public async gmailConnect(request: FastifyRequest, reply: FastifyReply) {
    const state = await authService.createOAuthState(request.server.redis, 'google', { purpose: 'gmail-connect', userId: request.user.userId });
    return reply.send(successResponse({ url: authService.getGoogleAuthUrl(state, 'gmail-connect') }));
  }

  public async gmailConnectionResult(request: FastifyRequest<{ Body: { code: string } }>, reply: FastifyReply) {
    const result = await authService.consumeGmailConnectionResult(request.server.redis, request.body.code, request.user.userId);
    return result ? reply.send(successResponse(result)) : reply.status(400).send(errorResponse('Gmail connection result expired or belongs to another account. Please retry from Connections.'));
  }

  private async finishGmailConnection(request: FastifyRequest, reply: FastifyReply, userId: string, connected: boolean, message: string) {
    const result = await authService.createGmailConnectionResult(request.server.redis, { userId, connected, message });
    return reply.redirect(buildClientRedirectUrl(`/profile?gmail_result=${encodeURIComponent(result)}`));
  }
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

    let context: OAuthContext | null = null;
    try {
      context = state ? await authService.consumeOAuthContext(request.server.redis, state, 'google') : null;
      if (!context) {
        return reply.redirect(buildClientRedirectUrl('/?error=Invalid%20or%20expired%20Google%20login%20state'));
      }

      if (context.purpose === 'gmail-connect' && context.userId) {
        if (error || !code) return this.finishGmailConnection(request, reply, context.userId, false,
          'Gmail connection was cancelled or could not be authorized. You can keep using ApplyTrack and retry here.');
        await authService.connectGmail(code, context.userId);
        let message = 'Gmail connected. Manual Sync is ready.';
        if (env.GMAIL_SYNC_MODE === 'push') {
          try { await gmailService.setupWatch(context.userId); }
          catch { message = 'Gmail connected. Automatic tracking could not be started; Manual Sync is available.'; }
        }
        return this.finishGmailConnection(request, reply, context.userId, true, message);
      }
      if (error || !code) return reply.redirect(buildClientRedirectUrl(`/?error=${encodeURIComponent(error || 'Missing authorization code from Google')}`));

      const userProfile = await authService.handleGoogleCallback(code, context.userId);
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
      request.log.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Google callback error:');
      if (context?.purpose === 'gmail-connect' && context.userId) {
        return this.finishGmailConnection(request, reply, context.userId, false,
          'Gmail could not be connected. Use the Google account linked to this account (or the same verified email for a first connection), grant Gmail read-only access, and retry.');
      }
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
    let phase: 'exchange' | 'database' | 'session' = 'exchange';
    try {
      const sessionPayload = await authService.consumeAuthExchangeCode(request.server.redis, request.body.code);
      if (!sessionPayload) return reply.status(401).send({
        ...errorResponse('This sign-in code expired or was already used. Please start a new sign-in.'),
        code: 'AUTH_CODE_EXPIRED'
      });
      phase = 'database';
      if (!(await authService.sessionAccountExists(sessionPayload.userId))) {
        return reply.status(401).send({ ...errorResponse('Please start a new sign-in.'), code: 'AUTH_CODE_EXPIRED' });
      }
      phase = 'session';
      const token = request.server.jwt.sign(sessionPayload);
      return reply.send(successResponse({ token }, 'Authentication completed successfully'));
    } catch (error) {
      request.log.error({ phase, errorType: error instanceof Error ? error.name : 'unknown' }, 'Authentication exchange failed');
      return reply.status(503).send({
        ...errorResponse(phase === 'database'
          ? 'Sign-in could not reach the application database. Please try signing in again shortly.'
          : 'The sign-in service is temporarily unavailable. Please try signing in again shortly.'),
        code: phase === 'database' ? 'AUTH_DATABASE_UNAVAILABLE' : 'AUTH_SERVICE_UNAVAILABLE'
      });
    }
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
    return reply.send(successResponse({ url: provider === 'google' ? authService.getGoogleAuthUrl(state, 'delete') : authService.getGitHubAuthUrl(state) }));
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
