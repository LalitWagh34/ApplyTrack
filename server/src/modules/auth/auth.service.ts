/**
 * Auth Service
 * Manages Google OAuth 2.0 & GitHub OAuth authentication, token encryption, and user synchronization
 */
import { google } from 'googleapis';
import { publicPreferences, retrievalState, pruneGmailReview } from '../../services/gmail-retrieval-state.js';
import { prisma } from '@applytrack/database';
import { createHash, randomBytes } from 'node:crypto';
import type Redis from 'ioredis';
import { env } from '../../config/env.js';
import { cryptoService } from '../../services/crypto.service.js';
import { AuthProvider, OAuthUserProfile, UserSessionPayload } from './auth.types.js';

const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const AUTH_EXCHANGE_TTL_SECONDS = 60;
export interface OAuthContext { provider: AuthProvider; purpose?: 'delete'; userId?: string }

function hashSingleUseValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function consumeRedisValue(redis: Redis, key: string): Promise<string | null> {
  const result = await redis.eval(
    "local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]); end; return value",
    1,
    key
  );

  return typeof result === 'string' ? result : null;
}

function isUserSessionPayload(value: unknown): value is UserSessionPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.userId === 'string' && typeof payload.email === 'string';
}

export class AuthService {
  private getGoogleOAuthClient() {
    return new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );
  }

  /**
   * Generates Google OAuth consent screen URL with offline refresh token access
   */
  public getGoogleAuthUrl(state: string): string {
    const oauth2Client = this.getGoogleOAuthClient();

    return oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      state,
      scope: [
        'openid',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/gmail.metadata'
      ]
    });
  }

  /**
   * Exchanges Google authorization code for tokens, extracts profile, and updates DB
   */
  public async handleGoogleCallback(code: string, expectedUserId?: string): Promise<OAuthUserProfile & { userId: string }> {
    const oauth2Client = this.getGoogleOAuthClient();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data: profile } = await oauth2.userinfo.get();

    if (!profile.email) {
      throw new Error('Google OAuth failed: No email returned from profile');
    }

    if (expectedUserId) {
      const target = await prisma.user.findUnique({ where: { id: expectedUserId }, select: { googleId: true } });
      if (!target?.googleId || target.googleId !== profile.id) throw new Error('Sign in with the Google account already linked to this ApplyTrack account.');
    }
    const encryptedToken = tokens.refresh_token
      ? cryptoService.encrypt(tokens.refresh_token)
      : undefined;

    // Upsert User in database
    const user = expectedUserId ? await prisma.user.update({ where: { id: expectedUserId },
      data: { ...(encryptedToken && { encryptedGoogleToken: encryptedToken }) } }) : await prisma.user.upsert({
      where: { email: profile.email },
      update: {
        googleId: profile.id || undefined,
        ...(encryptedToken && { encryptedGoogleToken: encryptedToken }),
        isArchived: false
      },
      create: {
        email: profile.email,
        fullName: profile.name || null,
        avatarUrl: profile.picture || null,
        googleId: profile.id || null,
        encryptedGoogleToken: encryptedToken || null
      }
    });

    return {
      userId: user.id,
      providerId: profile.id || '',
      provider: 'google',
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl
    };
  }

  /**
   * Generates GitHub OAuth authorization URL
   */
  public getGitHubAuthUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: env.GITHUB_REDIRECT_URI,
      scope: 'read:user user:email',
      state
    });

    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  public async createOAuthState(redis: Redis, provider: AuthProvider, context?: { purpose: 'delete'; userId: string }): Promise<string> {
    const state = randomBytes(32).toString('base64url');
    const key = `auth:oauth-state:${hashSingleUseValue(state)}`;
    const result = await redis.set(key, context ? JSON.stringify({ provider, ...context }) : provider, 'EX', OAUTH_STATE_TTL_SECONDS, 'NX');

    if (result !== 'OK') {
      throw new Error('Unable to initialize secure OAuth state');
    }

    return state;
  }

  public async consumeOAuthState(redis: Redis, state: string, provider: AuthProvider): Promise<boolean> {
    return Boolean(await this.consumeOAuthContext(redis, state, provider));
  }

  public async consumeOAuthContext(redis: Redis, state: string, provider: AuthProvider): Promise<OAuthContext | null> {
    const key = `auth:oauth-state:${hashSingleUseValue(state)}`;
    const storedProvider = await consumeRedisValue(redis, key);
    if (storedProvider === provider) return { provider };
    try {
      const value = JSON.parse(storedProvider || 'null') as Partial<OAuthContext> | null;
      return value?.provider === provider && value.purpose === 'delete' && typeof value.userId === 'string'
        ? { provider, purpose: 'delete', userId: value.userId } : null;
    } catch { return null; }
  }

  public async createDeletionProof(redis: Redis, userId: string): Promise<string> {
    const proof = randomBytes(32).toString('base64url');
    if (await redis.set(`auth:delete-proof:${hashSingleUseValue(proof)}`, userId, 'EX', 300, 'NX') !== 'OK') {
      throw new Error('Unable to initialize deletion verification.');
    }
    return proof;
  }

  public async consumeDeletionProof(redis: Redis, proof: string, userId: string): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
    const result = await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]); return 1 end; return 0",
      1, `auth:delete-proof:${hashSingleUseValue(proof)}`, userId);
    return result === 1;
  }

  public async canReauthenticate(userId: string, provider: AuthProvider): Promise<boolean> {
    const account = await prisma.user.findUnique({ where: { id: userId }, select: { googleId: true, githubId: true } });
    return Boolean(provider === 'google' ? account?.googleId : account?.githubId);
  }

  public async sessionAccountExists(userId: string): Promise<boolean> {
    return Boolean(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }));
  }

  public async createAuthExchangeCode(redis: Redis, payload: UserSessionPayload): Promise<string> {
    const code = randomBytes(32).toString('base64url');
    const key = `auth:exchange:${hashSingleUseValue(code)}`;
    const result = await redis.set(key, JSON.stringify(payload), 'EX', AUTH_EXCHANGE_TTL_SECONDS, 'NX');

    if (result !== 'OK') {
      throw new Error('Unable to initialize secure authentication exchange');
    }

    return code;
  }

  public async consumeAuthExchangeCode(redis: Redis, code: string): Promise<UserSessionPayload | null> {
    const key = `auth:exchange:${hashSingleUseValue(code)}`;
    const serializedPayload = await consumeRedisValue(redis, key);
    if (!serializedPayload) return null;

    try {
      const payload = JSON.parse(serializedPayload) as unknown;
      return isUserSessionPayload(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  /**
   * Exchanges GitHub authorization code for access token, extracts user profile, and updates DB
   */
  public async handleGitHubCallback(code: string, expectedUserId?: string): Promise<OAuthUserProfile & { userId: string }> {
    // 1. Exchange code for access token
    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: env.GITHUB_REDIRECT_URI
      })
    });

    const tokenData = (await tokenResponse.json()) as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      throw new Error(`GitHub OAuth token error: ${tokenData.error || 'Failed to obtain access token'}`);
    }

    const accessToken = tokenData.access_token;

    // 2. Fetch GitHub user profile
    const userResponse = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'ApplyTrack-App'
      }
    });
    const ghUser = (await userResponse.json()) as { id: number; name?: string; login: string; avatar_url?: string; email?: string };

    // 3. Fetch primary email if not public in profile
    let primaryEmail = ghUser.email;
    if (!primaryEmail) {
      const emailsResponse = await fetch('https://api.github.com/user/emails', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'ApplyTrack-App'
        }
      });
      const emails = (await emailsResponse.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
      const verifiedPrimary = emails.find((e) => e.primary && e.verified) || emails[0];
      primaryEmail = verifiedPrimary?.email;
    }

    if (!primaryEmail) {
      throw new Error('GitHub OAuth failed: No verified email associated with this account');
    }

    if (expectedUserId) {
      const target = await prisma.user.findUnique({ where: { id: expectedUserId }, select: { githubId: true } });
      if (!target?.githubId || target.githubId !== String(ghUser.id)) throw new Error('Sign in with the GitHub account already linked to this ApplyTrack account.');
    }
    const encryptedToken = cryptoService.encrypt(accessToken);

    // 4. Upsert User in database
    const user = expectedUserId ? await prisma.user.update({ where: { id: expectedUserId },
      data: { encryptedGithubToken: encryptedToken } }) : await prisma.user.upsert({
      where: { email: primaryEmail },
      update: {
        githubId: String(ghUser.id),
        encryptedGithubToken: encryptedToken,
        isArchived: false
      },
      create: {
        email: primaryEmail,
        fullName: ghUser.name || ghUser.login,
        avatarUrl: ghUser.avatar_url || null,
        githubId: String(ghUser.id),
        encryptedGithubToken: encryptedToken
      }
    });

    return {
      userId: user.id,
      providerId: String(ghUser.id),
      provider: 'github',
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl
    };
  }

  /**
   * Fetches user profile with linked provider statuses
   */
  public async getUserProfile(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        deletionRequestedAt: true,
        fullName: true,
        avatarUrl: true,
        googleId: true,
        encryptedGoogleToken: true,
        googleWatchExpiry: true,
        gmailLastSyncAt: true,
        githubId: true,
        preferences: true,
        createdAt: true
      }
    });

    if (!user) {
      return null;
    }

    return {
      id: user.id,
      email: user.email,
      googleId: user.googleId,
      accountDeletionPending: Boolean(user.deletionRequestedAt),
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      hasGoogleLinked: Boolean(user.encryptedGoogleToken),
      googleWatchExpiry: user.googleWatchExpiry,
      gmailLastSyncAt: user.gmailLastSyncAt,
      gmailSyncMode: env.GMAIL_SYNC_MODE,
      gmailReviewCount: (() => { const state = retrievalState(user.preferences); return state ? pruneGmailReview(state).unmatchedIds?.length || 0 : 0; })(),
      hasGithubLinked: Boolean(user.githubId),
      preferences: publicPreferences(user.preferences),
      createdAt: user.createdAt
    };
  }
}

export const authService = new AuthService();
export default authService;
