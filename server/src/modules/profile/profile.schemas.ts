import { z } from 'zod';

const webUrl = z.string().max(1000).refine(value => {
  if (!value) return true;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
}, 'Enter a valid public web URL.');
export const avatarSchema = z.string().max(180_000).refine(value => {
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return true;
  try { const url = new URL(value); return value.length <= 2000 && url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}, 'Use a compressed PNG, JPEG or WebP photo, or an HTTPS image URL.').nullable();
export const profileUpdateSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter your display name.').max(100).optional(),
  avatarUrl: avatarSchema.optional(), targetRole: z.string().trim().max(200).optional(),
  topSkills: z.array(z.string().trim().min(1).max(100)).max(4).optional(),
  portfolioLink: webUrl.optional(), topProjects: z.array(z.string().trim().min(1).max(1000)).max(3).optional(),
  followUpCadenceDays: z.union([z.literal(4), z.literal(7), z.literal(10), z.literal(14)]).optional(),
  notificationsEnabled: z.boolean().optional(),
  onboardingCompleted: z.literal(true).optional()
}).strict();
export const resumeSchema = z.object({
  fileBase64: z.string().min(1).max(7_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  fileName: z.string().max(255).optional(), ai: z.unknown().optional()
}).strict();
export class ProfileError extends Error {
  constructor(message: string, public readonly statusCode = 400) { super(message); }
}
