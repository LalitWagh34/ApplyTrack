import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPublicAddress } from '../../services/ai-provider.service.js';

export class JobPageError extends Error {}
export function validateJobPageUrl(raw: string): URL {
  let url: URL; try { url = new URL(raw); } catch { throw new JobPageError('Enter a full public HTTPS job link.'); }
  if (raw.length > 2048 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') || url.hostname.length > 253
    || /(?:^|\.)(localhost|local|internal|test|invalid|onion)\.?$/i.test(url.hostname) || !/^[a-z\d.-]+$/i.test(url.hostname)) {
    throw new JobPageError('Automatic details require a public HTTPS link on the standard port, without embedded credentials. You can still save the link manually.');
  }
  url.hash = ''; return url;
}
async function withDeadline<Value>(operation: Promise<Value>, remaining: number): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new JobPageError('The job page took too long to respond.')), Math.max(1, remaining)); timer.unref(); })]); }
  finally { if (timer) clearTimeout(timer); }
}
/** HTTPS GET with DNS pinning, public addresses only, bounded bytes/time and checked redirects. No cookies or app credentials. */
export async function fetchJobPage(raw: string): Promise<string> {
  let url = validateJobPageUrl(raw); const expires = Date.now() + 8000;
  const maximum = 1_000_000; const seen = new Set<string>();
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (seen.has(url.href) || Date.now() >= expires) throw new JobPageError('The job page redirected repeatedly or timed out.');
    seen.add(url.href);
    const addresses = await withDeadline(lookup(url.hostname, { all: true, verbatim: true }), expires - Date.now());
    if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw new JobPageError('This link does not resolve to a public website.');
    const pinned = addresses[0];
    const result = await new Promise<{ html?: string; location?: string }>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, result?: { html?: string; location?: string }) => { if (settled) return; settled = true; clearTimeout(deadline); if (error) reject(error); else resolve(result || {}); };
      const request = httpsRequest(url, { method: 'GET', agent: false, family: pinned.family,
        headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'identity', 'User-Agent': 'ApplyTrack/1.0 (user-requested job preview)' },
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family), timeout: Math.max(1, expires - Date.now())
      }, response => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status)) { const location = response.headers.location; response.destroy(); if (!location) finish(new JobPageError('The job page redirect was incomplete.')); else finish(undefined, { location }); return; }
        if (status !== 200 || !/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers['content-type'] || '')
          || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') || Number(response.headers['content-length'] || 0) > maximum) {
          response.destroy(); finish(new JobPageError('This website did not provide an accessible job page.')); return;
        }
        let bytes = 0; const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > maximum) { finish(new JobPageError('This job page is too large to import.')); response.destroy(); request.destroy(); } else chunks.push(chunk); });
        response.on('error', () => finish(new JobPageError('The job page could not be read.')));
        response.on('aborted', () => finish(new JobPageError('The job page response was interrupted.')));
        response.on('end', () => finish(undefined, { html: Buffer.concat(chunks).toString('utf8') }));
      });
      const deadline = setTimeout(() => { finish(new JobPageError('The job page took too long to respond.')); request.destroy(); }, Math.max(1, expires - Date.now())); deadline.unref();
      request.on('error', () => finish(new JobPageError('The job page could not be reached.')));
      request.on('timeout', () => { finish(new JobPageError('The job page took too long to respond.')); request.destroy(); });
      request.end();
    });
    if (result.html !== undefined) return result.html;
    if (redirects === 3 || !result.location) throw new JobPageError('The job page redirected too many times.');
    url = validateJobPageUrl(new URL(result.location, url).href);
  }
  throw new JobPageError('The job page could not be read.');
}
