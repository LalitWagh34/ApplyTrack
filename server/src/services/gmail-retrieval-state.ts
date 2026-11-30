import { z } from 'zod';
export const gmailRetrievalSchema = z.object({
  cursor: z.string().min(1), cutoff: z.string().datetime(),
  classificationVersion: z.number().int().positive().optional(),
  snapshotPages: z.number().int().min(0).max(5), snapshotComplete: z.boolean(),
  snapshotPageToken: z.string().optional(), historyPageToken: z.string().optional(),
  initialLimitReached: z.boolean().optional(),
  deferredIds: z.array(z.string()).max(500).optional(),
  unmatchedIds: z.array(z.string()).max(500).optional(),
  unmatchedRetryKey: z.string().optional(),
  unmatchedRetryIds: z.array(z.string()).max(500).optional(),
  pending: z.object({ kind: z.enum(['snapshot', 'history', 'deferred']), ids: z.array(z.string()).max(10000), nextPageToken: z.string().optional(), nextCursor: z.string().optional() }).optional()
});
export type GmailRetrievalState = z.infer<typeof gmailRetrievalSchema>;
export function retrievalState(preferences: unknown): GmailRetrievalState | null {
  const value = preferences && typeof preferences === 'object' ? (preferences as Record<string, unknown>).gmailRetrieval : null;
  const parsed = gmailRetrievalSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function publicPreferences(preferences: unknown): Record<string, unknown> {
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return {};
  const { gmailRetrieval: _privateState, ...rest } = preferences as Record<string, unknown>;
  return rest;
}
