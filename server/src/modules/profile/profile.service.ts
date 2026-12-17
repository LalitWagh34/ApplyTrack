/**
 * Profile Service
 * In-memory resume text extraction via pdf-parse & Groq AI structuring
 * Updates user.preferences JSONB column with zero disk persistence
 */
import { prisma, Prisma } from '@applytrack/database';
import pdf from 'pdf-parse';
import { z } from 'zod';
import { publicPreferences } from '../../services/gmail-retrieval-state.js';
import { hasGmailReadAccess } from '../../services/gmail-content.js';
import type { AiOptions } from '../../services/ai-provider.service.js';
import { generateAiJson } from '../../services/ai-generation.service.js';
import { env } from '../../config/env.js';
import { profileUpdateSchema, ProfileError } from './profile.schemas.js';
import { avatarSchema } from './profile.schemas.js';
import { cryptoService } from '../../services/crypto.service.js';
import { google } from 'googleapis';
import { UserPreferences, UpdateProfileRequest, ProfileResponse } from './profile.types.js';

export class ProfileService {
  public async getProviderPhoto(userId: string): Promise<{ avatarUrl: string }> {
    const user = await prisma.user.findUnique({ where: { id: userId, isArchived: false }, select: { encryptedGoogleToken: true, encryptedGithubToken: true } });
    if (!user) throw new ProfileError('Account not found.', 404);
    let picture: unknown;
    if (user.encryptedGoogleToken) {
      const client = new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.GOOGLE_REDIRECT_URI);
      client.setCredentials({ refresh_token: cryptoService.decrypt(user.encryptedGoogleToken) });
      picture = (await google.oauth2({ version: 'v2', auth: client }).userinfo.get({}, { timeout: 10_000 })).data.picture;
    } else if (user.encryptedGithubToken) {
      const response = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${cryptoService.decrypt(user.encryptedGithubToken)}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new ProfileError('Reconnect GitHub before fetching its photo.', 502);
      picture = (await response.json() as { avatar_url?: unknown }).avatar_url;
    } else throw new ProfileError('Connect Google or GitHub before fetching a login photo.');
    const parsed = avatarSchema.safeParse(picture);
    if (!parsed.success || !parsed.data || !parsed.data.startsWith('https://')) throw new ProfileError('The provider did not return a valid profile photo.', 502);
    return { avatarUrl: parsed.data };
  }
  /**
   * Fetches user profile with saved AI context preferences
   */
  public async getProfile(userId: string): Promise<ProfileResponse | null> {
    const user = await prisma.user.findUnique({
      where: { id: userId, isArchived: false },
      select: {
        id: true,
        email: true,
        fullName: true,
        avatarUrl: true,
        encryptedGoogleToken: true,
        googleWatchExpiry: true,
        gmailLastSyncAt: true,
        githubId: true,
        preferences: true
      }
    });

    if (!user) {
      return null;
    }

    const prefs = (user.preferences as UserPreferences) || {};

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      hasGoogleLinked: Boolean(user.encryptedGoogleToken),
      gmailNeedsReconnect: Boolean(user.encryptedGoogleToken) && !hasGmailReadAccess(user.preferences),
      googleWatchExpiry: user.googleWatchExpiry,
      gmailLastSyncAt: user.gmailLastSyncAt,
      gmailSyncMode: env.GMAIL_SYNC_MODE,
      hasGithubLinked: Boolean(user.githubId),
      preferences: {
        targetRole: prefs.targetRole || '',
        topSkills: Array.isArray(prefs.topSkills) ? prefs.topSkills : [],
        portfolioLink: prefs.portfolioLink || '',
        topProjects: Array.isArray(prefs.topProjects) ? prefs.topProjects : [],
        followUpCadenceDays: typeof prefs.followUpCadenceDays === 'number' ? prefs.followUpCadenceDays : 7,
        ...(typeof prefs.notificationsEnabled === 'boolean' && { notificationsEnabled: prefs.notificationsEnabled }),
        ...(prefs.onboardingCompleted === true && { onboardingCompleted: true })
      }
    };
  }

  /**
   * Parses uploaded PDF resume in memory and structures AI context with Groq
   */
  public async parseResume(
    userId: string,
    fileBase64: string,
    ai?: AiOptions
  ): Promise<{ fullName?: string; preferences: UserPreferences }> {
    // 1. Decode base64 buffer in-memory (No file written to disk)
    const buffer = Buffer.from(fileBase64, 'base64');
    if (buffer.length > 5 * 1024 * 1024 || buffer.subarray(0, 5).toString() !== '%PDF-') throw new ProfileError('Upload a valid PDF no larger than 5 MB.');
    const pdfData = await pdf(buffer);
    const resumeText = (pdfData.text || '').slice(0, 8000); // Take first ~8k chars for AI context

    // 2. Call Groq AI to extract structured JSON
    let extracted: {
      fullName?: string;
      targetRole?: string;
      topSkills?: string[];
      portfolioLink?: string;
      topProjects?: string[];
    } = {};

    if (ai?.mode !== 'template') {
      const systemPrompt = `You are an elite technical recruiter and AI resume parser.
Analyze the resume text and extract the candidate's core profile into clean JSON.

Output format must be strictly a JSON object with:
- "fullName": string (candidate full name)
- "targetRole": string (e.g. "Frontend Engineer", "Full Stack Developer", "Software Engineer")
- "topSkills": string[] (maximum 3 to 4 primary technologies they excel at, e.g. ["React", "TypeScript", "Node.js"])
- "portfolioLink": string (GitHub, personal portfolio, or LinkedIn URL if found in text, else "")
- "topProjects": string[] (maximum 2 concise one-line summaries of their best featured projects and tech used)

Do not wrap with markdown code blocks or add conversational text. Return only valid JSON.`;

      const result = await generateAiJson(userId, ai, systemPrompt, 'Resume content:\n' + resumeText, 1000);
      extracted = z.object({
        fullName: z.string().max(200).optional(), targetRole: z.string().max(200).optional(),
        topSkills: z.array(z.string().max(100)).max(4).optional(), portfolioLink: z.string().max(500).optional(),
        topProjects: z.array(z.string().max(1000)).max(3).optional()
      }).parse(result);
    }

    // 3. Fallback extraction if Groq key missing
    if (!extracted.topSkills || extracted.topSkills.length === 0) {
      const techKeywords = ['React', 'Node.js', 'TypeScript', 'JavaScript', 'Python', 'Go', 'Next.js', 'PostgreSQL', 'Tailwind', 'Fastify', 'Docker'];
      const tokens = new Set(resumeText.toLowerCase().split(/[^a-z0-9.+#]+/).map(value => value.replace(/^\.+|\.+$/g, '')));
      const foundSkills = techKeywords.filter(kw => tokens.has(kw.toLowerCase())).slice(0, 4);
      extracted.topSkills = foundSkills;
    }

    // Extraction is a preview. Only an explicit profile save persists these fields.
    return { fullName: extracted.fullName, preferences: {
      ...(extracted.targetRole && { targetRole: extracted.targetRole }),
      ...(extracted.topSkills && { topSkills: extracted.topSkills.slice(0, 4) }),
      ...(extracted.portfolioLink && { portfolioLink: extracted.portfolioLink }),
      ...(extracted.topProjects && { topProjects: extracted.topProjects.slice(0, 3) })
    } };
  }

  /**
   * Updates user profile and preferences manually
   */
  public async updateProfile(userId: string, data: UpdateProfileRequest): Promise<ProfileResponse> {
    data = profileUpdateSchema.parse(data);
    return prisma.$transaction(async transaction => {
    const locked = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR UPDATE`;
    if (!locked.length) throw new ProfileError('This account is unavailable.', 404);
    const currentUser = await transaction.user.findUnique({ where: { id: userId } });
    const existingPrefs = (currentUser?.preferences as Record<string, unknown>) || {};

    const updatedPrefs: UserPreferences = {
      ...existingPrefs,
      ...(data.targetRole !== undefined && { targetRole: data.targetRole }),
      ...(data.topSkills !== undefined && { topSkills: data.topSkills.slice(0, 4) }),
      ...(data.portfolioLink !== undefined && { portfolioLink: data.portfolioLink }),
      ...(data.topProjects !== undefined && { topProjects: data.topProjects.slice(0, 3) }),
      ...(data.followUpCadenceDays !== undefined && { followUpCadenceDays: data.followUpCadenceDays }),
      ...(data.notificationsEnabled !== undefined && { notificationsEnabled: data.notificationsEnabled }),
      ...(data.onboardingCompleted === true && { onboardingCompleted: true })
    };

    const updatedUser = await transaction.user.update({
      where: { id: userId },
      data: {
        ...(data.fullName !== undefined && { fullName: data.fullName }),
        ...(data.avatarUrl !== undefined && { avatarUrl: data.avatarUrl }),
        preferences: updatedPrefs as Prisma.InputJsonObject
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        avatarUrl: true,
        encryptedGoogleToken: true,
        googleWatchExpiry: true,
        gmailLastSyncAt: true,
        githubId: true,
        preferences: true
      }
    });

    return {
      id: updatedUser.id,
      email: updatedUser.email,
      fullName: updatedUser.fullName,
      avatarUrl: updatedUser.avatarUrl,
      hasGoogleLinked: Boolean(updatedUser.encryptedGoogleToken),
      googleWatchExpiry: updatedUser.googleWatchExpiry,
      gmailLastSyncAt: updatedUser.gmailLastSyncAt,
      gmailSyncMode: env.GMAIL_SYNC_MODE,
      hasGithubLinked: Boolean(updatedUser.githubId),
      preferences: publicPreferences(updatedPrefs)
    };
    });
  }
}

export const profileService = new ProfileService();
export default profileService;
