import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { TextDecoder } from 'node:util';
import { isPublicAddress } from '../../services/ai-provider.service.js';

export type JobPageFailure = 'invalid-link' | 'address' | 'timeout' | 'blocked' | 'rate-limit' | 'unavailable' | 'too-large' | 'format' | 'redirect' | 'network';
export class JobPageError extends Error {
  constructor(message: string, public readonly reason: JobPageFailure = 'network') { super(message); }
}

/** RFC 6052's well-known NAT64 prefix is safe only when its embedded IPv4 target is public. */
export function isPublicJobPageAddress(address: string): boolean {
  if (isPublicAddress(address)) return true;
  if (isIP(address) !== 6) return false;
  try {
    const canonical = new URL(`https://[${address}]/`).hostname.slice(1, -1);
    const translated = canonical.match(/^64:ff9b::([a-f\d]{1,4}):([a-f\d]{1,4})$/i);
    if (!translated) return false;
    const high = Number.parseInt(translated[1], 16); const low = Number.parseInt(translated[2], 16);
    return isPublicAddress([high >>> 8, high & 255, low >>> 8, low & 255].join('.'));
  } catch { return false; }
}
export function validateJobPageUrl(raw: string): URL {
  let url: URL; try { url = new URL(raw); } catch { throw new JobPageError('Enter a full public HTTPS job link.', 'invalid-link'); }
  if (raw.length > 2048 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') || url.hostname.length > 253
    || /(?:^|\.)(localhost|local|internal|test|invalid|onion)\.?$/i.test(url.hostname) || !/^[a-z\d.-]+$/i.test(url.hostname)) {
    throw new JobPageError('Automatic details require a public HTTPS link on the standard port, without embedded credentials. You can still save the link manually.', 'invalid-link');
  }
  url.hash = ''; return url;
}
async function withDeadline<Value>(operation: Promise<Value>, remaining: number): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new JobPageError('The job page took too long to respond.', 'timeout')), Math.max(1, remaining)); timer.unref(); })]); }
  finally { if (timer) clearTimeout(timer); }
}
function decodeJobPage(bytes: Buffer, contentType: string): string {
  const header = contentType.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1];
  const prefix = bytes.subarray(0, 4096).toString('latin1');
  const declared = prefix.match(/<meta\b[^>]*\bcharset\s*=\s*["']?([^\s;"'/>]+)/i)?.[1];
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
    : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8' : undefined;
  try { return new TextDecoder(bom || header || declared || 'utf-8').decode(bytes); }
  catch { throw new JobPageError('The job page uses an unsupported text encoding.', 'format'); }
}
/** HTTPS GET with DNS pinning, public addresses only, bounded bytes/time and checked redirects. No cookies or app credentials. */
async function fetchJobResource(raw: string, format: 'html' | 'json', expiresAt?: number): Promise<string> {
  let url = validateJobPageUrl(raw); const expires = Math.min(expiresAt ?? Infinity, Date.now() + 8000);
  const origin = url.origin;
  const maximum = 1_000_000; const seen = new Set<string>();
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (Date.now() >= expires) throw new JobPageError('The job page took too long to respond.', 'timeout');
    if (seen.has(url.href)) throw new JobPageError('The job page redirected repeatedly.', 'redirect');
    seen.add(url.href);
    const addresses = await withDeadline(lookup(url.hostname, { all: true, verbatim: true }), expires - Date.now());
    if (!addresses.length || addresses.some(item => isIP(item.address) !== item.family || !isPublicJobPageAddress(item.address))) throw new JobPageError('This link does not resolve to a public website.', 'address');
    const pinned = addresses.find(item => item.family === 4) || addresses[0];
    const result = await new Promise<{ html?: string; location?: string }>((resolve, reject) => {
      let settled = false;
      let cleanupResponse: (() => void) | undefined;
      const finish = (error?: Error, result?: { html?: string; location?: string }) => { if (settled) return; settled = true; clearTimeout(deadline); cleanupResponse?.(); if (error) reject(error); else resolve(result || {}); };
      const request = httpsRequest(url, { method: 'GET', agent: false, family: pinned.family,
        headers: { Accept: format === 'json' ? 'application/json' : 'text/html,application/xhtml+xml', 'Accept-Encoding': 'gzip, deflate, br', 'User-Agent': 'ApplyTrack/1.0 (user-requested job preview)' },
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family), timeout: Math.max(1, expires - Date.now())
      }, response => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status)) { const location = response.headers.location; response.destroy(); if (!location) finish(new JobPageError('The job page redirect was incomplete.', 'redirect')); else finish(undefined, { location }); return; }
        if (status !== 200) {
          response.destroy(); finish(new JobPageError('This website did not provide an accessible job page.', status === 429 ? 'rate-limit' : [401, 403].includes(status) ? 'blocked' : 'unavailable')); return;
        }
        const contentType = response.headers['content-type'] || '';
        const encoding = (response.headers['content-encoding'] || 'identity').trim().toLowerCase();
        const readable = format === 'json' ? /^application\/(?:[\w.-]+\+)?json(?:;|$)/i : /^(text\/html|application\/xhtml\+xml)(?:;|$)/i;
        if (!readable.test(contentType)
          || !['identity', 'gzip', 'deflate', 'br'].includes(encoding)) {
          response.destroy(); finish(new JobPageError('This website did not provide an accessible job page.', 'format')); return;
        }
        if (Number(response.headers['content-length'] || 0) > maximum) {
          response.destroy(); finish(new JobPageError('This job page is too large to import.', 'too-large')); return;
        }
        let received = 0; let expanded = 0; const chunks: Buffer[] = [];
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : null;
        cleanupResponse = () => { decoder?.destroy(); };
        const stop = (error: Error) => { finish(error); response.destroy(); decoder?.destroy(); request.destroy(); };
        const collect = (chunk: Buffer) => {
          if (settled) return;
          expanded += chunk.length;
          if (expanded > maximum) stop(new JobPageError('This job page is too large to import.', 'too-large'));
          else chunks.push(chunk);
        };
        const complete = () => {
          if (settled) return;
          try { const bytes = Buffer.concat(chunks); finish(undefined, { html: format === 'json' ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : decodeJobPage(bytes, contentType) }); }
          catch (error) { stop(error instanceof JobPageError ? error : new JobPageError('The job page could not be decoded.', 'format')); }
        };
        decoder?.on('data', collect);
        decoder?.on('end', complete);
        decoder?.on('error', () => stop(new JobPageError('The compressed job page could not be decoded.', 'format')));
        response.on('data', (chunk: Buffer) => {
          if (settled) return;
          received += chunk.length;
          if (received > maximum) stop(new JobPageError('This job page is too large to import.', 'too-large'));
          else if (decoder) decoder.write(chunk);
          else collect(chunk);
        });
        response.on('error', () => stop(new JobPageError('The job page could not be read.')));
        response.on('aborted', () => stop(new JobPageError('The job page response was interrupted.')));
        response.on('close', () => { if (settled) decoder?.destroy(); });
        response.on('end', () => { if (!settled) { if (decoder) decoder.end(); else complete(); } });
      });
      const deadline = setTimeout(() => { finish(new JobPageError('The job page took too long to respond.', 'timeout')); request.destroy(); }, Math.max(1, expires - Date.now())); deadline.unref();
      request.on('error', () => finish(new JobPageError('The job page could not be reached.')));
      request.on('timeout', () => { finish(new JobPageError('The job page took too long to respond.', 'timeout')); request.destroy(); });
      request.end();
    });
    if (result.html !== undefined) return result.html;
    if (redirects === 3 || !result.location) throw new JobPageError('The job page redirected too many times.', 'redirect');
    url = validateJobPageUrl(new URL(result.location, url).href);
    if (format === 'json' && url.origin !== origin) throw new JobPageError('The job data redirected away from its provider.', 'redirect');
  }
  throw new JobPageError('The job page could not be read.');
}
export function fetchJobPage(raw: string, expiresAt?: number): Promise<string> {
  return fetchJobResource(raw, 'html', expiresAt);
}
export async function fetchJobJson(raw: string, expiresAt?: number): Promise<unknown> {
  const text = await fetchJobResource(raw, 'json', expiresAt);
  try { return JSON.parse(text) as unknown; }
  catch { throw new JobPageError('The job provider returned unreadable data.', 'format'); }
}
