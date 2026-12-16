import { fetchJobPage, fetchJobJson, validateJobPageUrl, JobPageError, JobPageFailure } from './job-page.transport.js';
import { parseJobPage, JobPagePreview } from './job-page.parser.js';
import { jobPlatformRequest, parsePlatformJob, mergePlatformPreview } from './job-platforms.js';

export class JobPreviewError extends Error { constructor(message: string, public readonly statusCode: number) { super(message); } }
const previewFailures: Record<JobPageFailure, string> = {
  'invalid-link': 'This link redirected to an unsupported page.',
  address: 'This link could not be reached safely.',
  timeout: 'The website took too long to respond. Try again later.',
  blocked: 'The website restricted this lookup. Open the original posting.',
  'rate-limit': 'The website is limiting requests. Try again later.',
  unavailable: 'This posting is unavailable or may have moved.',
  'too-large': 'This job page is too large to import automatically.',
  format: 'No readable job page was returned.',
  redirect: 'The website kept redirecting. Use a direct posting link.',
  network: 'The website could not be reached. Try again later.'
};
/** Small per-process budget; never starts a worker, stores job content, or calls Redis. */
export function createJobPreviewService(fetchPage: (url: string, expiresAt?: number) => Promise<string> = fetchJobPage,
  fetchJson: (url: string, expiresAt?: number) => Promise<unknown> = fetchJobJson) {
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
      try {
        const expiresAt = Date.now() + 12_000;
        const platform = jobPlatformRequest(jobUrl);
        let imported: JobPagePreview | null = null;
        let platformError: unknown;
        // Workday's route is recognized, but its response adapter stays off
        // until the separately requested public format check is approved.
        if (platform && platform.provider !== 'workday') {
          try { imported = parsePlatformJob(platform, await fetchJson(platform.endpoint, Date.now() + 5000), jobUrl); }
          catch (error) { platformError = error; }
          if (imported?.status === 'extracted') return imported;
        }
        try {
          const html = parseJobPage(await fetchPage(jobUrl, expiresAt), jobUrl);
          return imported ? mergePlatformPreview(imported, html) : html;
        } catch (error) {
          if (imported) return imported;
          if (platformError instanceof JobPageError && ['rate-limit', 'blocked'].includes(platformError.reason)) throw platformError;
          throw error;
        }
      }
      catch (error: unknown) {
        const reason = error instanceof JobPageError ? error.reason : 'network';
        return { status: 'unavailable', source: 'link', fields: { jobUrl }, message: `${previewFailures[reason]} Your link is kept.` };
      }
      finally { active--; }
    }
  };
}
export const jobPreviewService = createJobPreviewService();
