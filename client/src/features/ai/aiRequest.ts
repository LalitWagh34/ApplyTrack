/** Bound AI waits and surface backend errors without retrying billable requests. */
export async function requestAiJson(url: string, options: RequestInit, timeoutMs = 45_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const value = json && typeof json === 'object' ? json as Record<string, unknown> : null;
      const message = typeof value?.message === 'string' ? value.message : typeof value?.error === 'string' ? value.error : null;
      throw new Error(message || (response.status === 401 ? 'Your session expired. Sign in again.'
        : response.status === 429 ? 'The request limit was reached. Try again later.'
          : 'The backend could not complete the AI request. Try again shortly.'));
    }
    if (!json || typeof json !== 'object') throw new Error('The backend returned an invalid response. Check that the latest backend is deployed.');
    return json;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The request timed out. The backend may still be starting. Try again shortly.');
    if (error instanceof TypeError) throw new Error('Could not reach the backend. Check your connection and try again.');
    throw error;
  } finally { clearTimeout(timer); }
}
