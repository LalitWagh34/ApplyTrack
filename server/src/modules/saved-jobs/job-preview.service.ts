import { fetchJobPage, validateJobPageUrl } from './job-page.transport.js';
import { parseJobPage, JobPagePreview } from './job-page.parser.js';

export class JobPreviewError extends Error { constructor(message: string, public readonly statusCode: number) { super(message); } }
/** Small per-process budget; never starts a worker, stores job content, or calls Redis. */
export function createJobPreviewService(fetchPage: (url: string) => Promise<string> = fetchJobPage) {
  const budgets = new Map<string, { count: number; until: number }>(); let active = 0;
  return {
    async preview(userId: string, jobUrl: string): Promise<JobPagePreview> {
      try { validateJobPageUrl(jobUrl); } catch (error) { throw new JobPreviewError(error instanceof Error ? error.message : 'Use a public HTTPS job link.', 400); }
      const now = Date.now();
      for (const [owner, budget] of budgets) if (budget.until <= now) budgets.delete(owner);
      const budget = budgets.get(userId) || { count: 0, until: now + 60_000 };
      if (budget.count >= 5 || (!budgets.has(userId) && budgets.size >= 1000)) throw new JobPreviewError('Too many link lookups. Wait a minute, or fill in the details manually.', 429);
      if (active >= 2) throw new JobPreviewError('Link lookup is busy. Try again shortly, or enter the details manually.', 429);
      budget.count++; budgets.set(userId, budget); active++;
      try { return parseJobPage(await fetchPage(jobUrl), jobUrl); }
      catch { return { status: 'unavailable', source: 'link', fields: { jobUrl }, message: 'This site could not be read. It may require sign-in or block access. Your link is kept; you can fill in the details manually.' }; }
      finally { active--; }
    }
  };
}
export const jobPreviewService = createJobPreviewService();
