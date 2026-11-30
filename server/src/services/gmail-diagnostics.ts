export type GmailFailureCategory = 'access' | 'rate_limit' | 'gmail_unavailable' | 'database' | 'parsing' | 'review_capacity';
export interface GmailFailure { category: GmailFailureCategory; count: number; message: string }
const messages: Record<GmailFailureCategory, string> = {
  access: 'Gmail access needs attention. Reconnect Gmail in Settings.',
  rate_limit: 'Gmail temporarily limited requests. Wait a few minutes before retrying.',
  gmail_unavailable: 'Some messages could not be read from Gmail. Try again shortly.',
  database: 'The application database could not complete some updates. Try again shortly.',
  parsing: 'Some messages could not be interpreted safely and remain pending.',
  review_capacity: 'The unmatched-email list is full. Review existing emails before retrying.'
};
export function gmailFailure(category: GmailFailureCategory, count = 1): GmailFailure { return { category, count, message: messages[category] }; }
export function classifyGmailFailure(error: unknown, phase: 'gmail' | 'processing'): GmailFailureCategory {
  const value = error && typeof error === 'object' ? error as { code?: unknown; name?: unknown; message?: unknown; response?: { status?: unknown } } : {};
  const code = value.code ?? value.response?.status;
  if (typeof code === 'string' && /^P\d{4}$/.test(code) || typeof value.name === 'string' && value.name.startsWith('Prisma')) return 'database';
  if (code === 429 || code === 403 && typeof value.message === 'string' && /quota|rate.?limit/i.test(value.message)) return 'rate_limit';
  if (code === 401 || code === 403 || typeof value.message === 'string' && /invalid_grant|insufficient.*scope/i.test(value.message)) return 'access';
  if (phase === 'gmail' && !(typeof value.message === 'string' && /no valid received date/i.test(value.message))) return 'gmail_unavailable';
  return 'parsing';
}
