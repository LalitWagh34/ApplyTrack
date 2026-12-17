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
import { GMAIL_READ_SCOPE, hasGmailReadAccess } from '../../services/gmail-content.js';

const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const AUTH_EXCHANGE_TTL_SECONDS = 5 * 60;
export type GoogleAuthPurpose = 'sign-in' | 'gmail-connect' | 'delete';
export interface OAuthContext { provider: AuthProvider; purpose?: 'delete' | 'gmail-connect'; userId?: string }
export interface GmailConnectionResult { userId: string; connected: boolean; message: string }
const GOOGLE_IDENTITY_SCOPES = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile'];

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
   * Requests mailbox access only for an explicit Gmail connection.
   */
  public getGoogleAuthUrl(state: string, purpose: GoogleAuthPurpose = 'sign-in'): string {
    const oauth2Client = this.getGoogleOAuthClient();

    return oauth2Client.generateAuthUrl({
      access_type: purpose === 'gmail-connect' ? 'offline' : 'online',
      ...(purpose === 'gmail-connect' ? { prompt: 'consent' } : purpose === 'delete' ? { prompt: 'select_account' } : {}),
      state,
      scope: purpose === 'gmail-connect' ? [...GOOGLE_IDENTITY_SCOPES, GMAIL_READ_SCOPE] : GOOGLE_IDENTITY_SCOPES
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

    if (!profile.id || !profile.email || !profile.verified_email) {
      throw new Error('Google OAuth failed: A verified Google identity is required');
    }

    if (expectedUserId) {
      const target = await prisma.user.findUnique({ where: { id: expectedUserId }, select: { googleId: true } });
      if (!target?.googleId || target.googleId !== profile.id) throw new Error('Sign in with the Google account already linked to this ApplyTrack account.');
    }
    // Identity-only login and deletion verification must preserve mailbox credentials.
    const identityOwner = await prisma.user.findUnique({ where: { googleId: profile.id } });
    const emailOwner = await prisma.user.findUnique({ where: { email: profile.email } });
    if ((emailOwner?.googleId && emailOwner.googleId !== profile.id)
      || (identityOwner && emailOwner && identityOwner.id !== emailOwner.id)) {
      throw new Error('This Google identity conflicts with an existing account.');
    }
    if (!expectedUserId && !identityOwner && emailOwner?.githubId) {
      throw new Error('Sign in with your linked GitHub account, then connect Gmail in Connections.');
    }
    const user = expectedUserId
      ? await prisma.user.findUniqueOrThrow({ where: { id: expectedUserId } })
      : identityOwner ? await prisma.user.update({ where: { id: identityOwner.id }, data: { isArchived: false } })
      : emailOwner ? await prisma.user.update({
        where: { id: emailOwner.id, AND: [{ googleId: null, githubId: null }] },
        data: { googleId: profile.id, isArchived: false }
      }) : await prisma.user.create({ data: {
        email: profile.email,
        fullName: profile.name || null,
        avatarUrl: profile.picture || null,
        googleId: profile.id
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

  public async connectGmail(code: string, userId: string): Promise<void> {
    const owner = await prisma.user.findUnique({ where: { id: userId, isArchived: false } });
    if (!owner || owner.deletionRequestedAt) throw new Error('This account cannot connect Gmail right now.');
    const client = this.getGoogleOAuthClient();
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);
    const { data: profile } = await google.oauth2({ version: 'v2', auth: client }).userinfo.get();
    if (!profile.id || !profile.email || !profile.verified_email) throw new Error('A verified Google identity is required.');
    if (owner.googleId ? owner.googleId !== profile.id : owner.email.toLowerCase() !== profile.email.toLowerCase()) {
      throw new Error('Choose the Google account already linked to this account, or the same verified email for a first connection.');
    }
    const identityOwner = await prisma.user.findUnique({ where: { googleId: profile.id } });
    if (identityOwner && identityOwner.id !== userId) throw new Error('This Google account is already linked to another ApplyTrack account.');
    if (!tokens.access_token) throw new Error('Reconnect Gmail and grant the requested mailbox permission.');
    const grant = await client.getTokenInfo(tokens.access_token);
    if (!grant.scopes.includes(GMAIL_READ_SCOPE)) throw new Error('Gmail read-only permission was not granted. Reconnect Gmail to detect application replies.');

    const refreshToken = tokens.refresh_token || (owner.encryptedGoogleToken ? cryptoService.decrypt(owner.encryptedGoogleToken) : null);
    if (!refreshToken) throw new Error('Reconnect Gmail to allow access for future Manual Sync requests.');
    // Validate the actual refresh credential, including legacy tokens, before claiming success.
    const refreshClient = this.getGoogleOAuthClient();
    refreshClient.setCredentials({ refresh_token: refreshToken });
    const access = await refreshClient.getAccessToken();
    if (!access.token) throw new Error('Reconnect Gmail: refresh authorization is unavailable.');
    const refreshGrant = await refreshClient.getTokenInfo(access.token);
    const refreshedProfile = await google.oauth2({ version: 'v2', auth: refreshClient }).userinfo.get();
    if (!refreshGrant.scopes.includes(GMAIL_READ_SCOPE) || refreshedProfile.data.id !== profile.id) {
      throw new Error('Reconnect Gmail: the saved authorization does not match this mailbox.');
    }
    await prisma.user.update({ where: { id: userId, isArchived: false, deletionRequestedAt: null, AND: [{ googleId: owner.googleId }] }, data: {
      googleId: profile.id,
      ...(tokens.refresh_token ? { encryptedGoogleToken: cryptoService.encrypt(tokens.refresh_token) } : {})
    } });
    // Merge only the private access marker; never replace concurrent preferences or sync state.
    const marked = await prisma.$executeRaw`UPDATE "User" SET "preferences" = jsonb_set(COALESCE("preferences", '{}'::jsonb), '{gmailReadAccessVersion}', '1'::jsonb)
      WHERE "id" = ${userId} AND "googleId" = ${profile.id} AND "isArchived" = false AND "deletionRequestedAt" IS NULL`;
    if (!marked) throw new Error('This account cannot connect Gmail right now.');
  }

  public async createGmailConnectionResult(redis: Redis, result: GmailConnectionResult): Promise<string> {
    const code = randomBytes(32).toString('base64url');
    if (await redis.set(`auth:gmail-result:${hashSingleUseValue(code)}`, JSON.stringify(result), 'EX', 300, 'NX') !== 'OK') {
      throw new Error('Unable to save Gmail connection result.');
    }
    return code;
  }

  public async consumeGmailConnectionResult(redis: Redis, code: string, userId: string): Promise<GmailConnectionResult | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
    const serialized = await consumeRedisValue(redis, `auth:gmail-result:${hashSingleUseValue(code)}`);
    try {
      const result: unknown = JSON.parse(serialized || 'null');
      if (!result || typeof result !== 'object') return null;
      const value = result as Record<string, unknown>;
      return value.userId === userId && typeof value.connected === 'boolean' && typeof value.message === 'string'
        ? { userId, connected: value.connected, message: value.message } : null;
    } catch { return null; }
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

  public async createOAuthState(redis: Redis, provider: AuthProvider, context?: { purpose: 'delete' | 'gmail-connect'; userId: string }): Promise<string> {
    if (context?.purpose === 'gmail-connect' && provider !== 'google') throw new Error('Gmail requires Google authorization.');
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
      return value?.provider === provider && (value.purpose === 'delete' || value.purpose === 'gmail-connect' && provider === 'google') && typeof value.userId === 'string' && value.userId.length > 0
        ? { provider, purpose: value.purpose, userId: value.userId } : null;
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
      gmailNeedsReconnect: Boolean(user.encryptedGoogleToken) && !hasGmailReadAccess(user.preferences),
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
