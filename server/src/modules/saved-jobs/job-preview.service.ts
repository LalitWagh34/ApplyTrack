import { fetchJobPage, validateJobPageUrl, JobPageError, JobPageFailure } from './job-page.transport.js';
import { parseJobPage, JobPagePreview } from './job-page.parser.js';

export class JobPreviewError extends Error { constructor(message: string, public readonly statusCode: number) { super(message); } }
const previewFailures: Record<JobPageFailure, string> = {
  'invalid-link': 'This link redirected to a page that cannot be imported. Try the public job posting link.',
  address: 'This link could not be reached safely. Try the public job posting link.',
  timeout: 'The website took too long to respond. Try again shortly.',
  blocked: 'The website restricted this lookup. Open the job posting to check whether it requires sign-in.',
  'rate-limit': 'The job website is limiting requests. Wait a little before trying again.',
  unavailable: 'The job page is unavailable or may have moved. Check that the posting is still open.',
  'too-large': 'This job page is too large to import automatically.',
  format: 'The link did not return a readable job page. Try the public job posting link.',
  redirect: 'The website kept redirecting. Try a direct link to the job posting.',
  network: 'The job website could not be reached. Try again shortly.'
};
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
      catch (error: unknown) {
        const reason = error instanceof JobPageError ? error.reason : 'network';
        return { status: 'unavailable', source: 'link', fields: { jobUrl }, message: `${previewFailures[reason]} Your link is kept; you can fill in the details manually.` };
      }
      finally { active--; }
    }
  };
}
export const jobPreviewService = createJobPreviewService();
