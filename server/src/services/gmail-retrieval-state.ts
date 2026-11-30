import { z } from 'zod';
export const gmailRetrievalSchema = z.object({
  cursor: z.string().min(1), cutoff: z.string().datetime(),
  classificationVersion: z.number().int().positive().optional(),
  snapshotPages: z.number().int().min(0).max(5), snapshotComplete: z.boolean(),
  snapshotPageToken: z.string().optional(), historyPageToken: z.string().optional(),
  initialLimitReached: z.boolean().optional(),
  deferredIds: z.array(z.string()).max(500).optional(),
  unmatchedIds: z.array(z.string()).max(500).optional(),
  unmatchedSeenAt: z.record(z.string().datetime()).refine(value => Object.keys(value).length <= 500).optional(),
  reviewResolutions: z.array(z.object({ id: z.string(), at: z.string().datetime(), action: z.enum(['ignore', 'link', 'create']), applicationId: z.string().optional() })).max(1000).optional(),
  unmatchedRetryKey: z.string().optional(),
  unmatchedRetryIds: z.array(z.string()).max(500).optional(),
  pending: z.object({ kind: z.enum(['snapshot', 'history', 'deferred']), ids: z.array(z.string()).max(10000), nextPageToken: z.string().optional(), nextCursor: z.string().optional() }).optional()
});
export type GmailRetrievalState = z.infer<typeof gmailRetrievalSchema>;
export const GMAIL_REVIEW_RETENTION_MS = 90 * 86_400_000;
export function pruneGmailReview(state: GmailRetrievalState, now = Date.now()): GmailRetrievalState {
  const seen = state.unmatchedSeenAt || {};
  const ids = state.unmatchedIds || [];
  const expired = new Set(ids.filter(id => seen[id] && Date.parse(seen[id]) <= now - GMAIL_REVIEW_RETENTION_MS));
  const resolutions = (state.reviewResolutions || []).filter(item => Date.parse(item.at) > now - GMAIL_REVIEW_RETENTION_MS);
  const resolved = new Set(resolutions.map(item => item.id));
  const keep = (id: string) => !expired.has(id) && !resolved.has(id);
  const unmatchedIds = ids.filter(keep);
  return { ...state, unmatchedIds, unmatchedSeenAt: Object.fromEntries(unmatchedIds.map(id => [id, seen[id] || new Date(now).toISOString()])),
    reviewResolutions: resolutions, unmatchedRetryIds: state.unmatchedRetryIds?.filter(keep),
    deferredIds: state.deferredIds?.filter(keep), pending: state.pending ? { ...state.pending, ids: state.pending.ids.filter(keep) } : undefined };
}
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
