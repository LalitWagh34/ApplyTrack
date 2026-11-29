import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { z } from 'zod';

export const aiOptionsSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('free') }).strict(),
  z.object({ mode: z.literal('template') }).strict(),
  z.object({
    mode: z.literal('byok'),
    provider: z.enum(['groq', 'openai', 'anthropic', 'gemini', 'compatible']),
    apiKey: z.string().trim().min(1).max(2048).regex(/^[\x21-\x7e]+$/),
    model: z.string().trim().min(1).max(150).regex(/^[a-zA-Z0-9._:/-]+$/),
    baseUrl: z.string().url().max(500).optional()
  }).strict()
]);
export type AiOptions = z.infer<typeof aiOptionsSchema>;
export type ByokOptions = Extract<AiOptions, { mode: 'byok' }>;

export class AiError extends Error {
  constructor(message: string, public readonly statusCode = 400) { super(message); }
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) === 6) {
    const first = Number.parseInt(address.split(':')[0], 16);
    const second = Number.parseInt(address.split(':')[1] || '0', 16);
    // Global unicast only; exclude tunnelling, documentation and special-use ranges.
    return first >= 0x2000 && first <= 0x3fff && first !== 0x2002
      && !(first === 0x2001 && (second < 0x200 || second === 0xdb8))
      && !(first === 0x3fff && second < 0x1000);
  }
  return false;
}

export function providerRequest(options: ByokOptions, system: string, prompt: string, maxTokens: number) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  let endpoint: string;
  let body: object;
  if (options.provider === 'anthropic') {
    endpoint = 'https://api.anthropic.com/v1/messages';
    headers['x-api-key'] = options.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    body = { model: options.model, system, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] };
  } else if (options.provider === 'gemini') {
    endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;
    headers['x-goog-api-key'] = options.apiKey;
    body = {
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens, responseMimeType: 'application/json' }
    };
  } else {
    const base = options.provider === 'compatible' ? options.baseUrl
      : options.provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1';
    if (!base) throw new AiError('Enter an HTTPS API base URL for the compatible provider.');
    endpoint = `${base.replace(/\/+$/, '')}/chat/completions`;
    headers.authorization = `Bearer ${options.apiKey}`;
    body = {
      model: options.model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      ...(options.provider === 'compatible' ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }),
      response_format: { type: 'json_object' },
      ...(options.provider === 'groq' && /^openai\/gpt-oss-(20b|120b)$/.test(options.model) ? { reasoning_effort: 'low', include_reasoning: false } : {})
    };
  }
  return { endpoint: new URL(endpoint), headers, body };
}

export function validateProviderUrl(url: URL): void {
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password
    || url.search || url.hash || isIP(url.hostname.replace(/^\[|\]$/g, ''))
    || !url.hostname.includes('.') || /\.(localhost|local|internal|test|invalid)$/i.test(url.hostname)) {
    throw new AiError('Use a public HTTPS provider hostname on port 443, without credentials or query parameters.');
  }
}

/** Pin validated DNS results to the TLS connection. Never follow redirects or log provider responses. */
export async function requestProvider(options: ByokOptions, system: string, prompt: string, maxTokens: number): Promise<unknown> {
  const { endpoint, headers, body } = providerRequest(options, system, prompt, maxTokens);
  validateProviderUrl(endpoint);
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await Promise.race([
      lookup(endpoint.hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new AiError('Provider DNS lookup timed out.', 502)), 5000);
        timer.unref();
      })
    ]);
  } catch { throw new AiError('Unable to resolve the provider hostname.', 502); }
  if (!addresses.length || addresses.some(result => !isPublicAddress(result.address))) {
    throw new AiError('Provider hostname must resolve exclusively to public addresses.');
  }
  const pinned = addresses[0];
  return new Promise<unknown>((resolve, reject) => {
    const fail = () => reject(new AiError('Provider request failed or timed out. Check your provider settings.', 502));
    const request = httpsRequest(endpoint, {
      method: 'POST', headers, agent: false, family: pinned.family,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      timeout: 25_000
    }, response => {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        const status = response.statusCode;
        response.destroy();
        reject(new AiError(status === 401 || status === 403 ? 'Provider rejected the API key or model access.'
          : (status === 400 || status === 404) && options.provider === 'groq' && options.model === 'llama-3.3-70b-versatile' ? 'Groq retired llama-3.3-70b-versatile for free and developer accounts. Select openai/gpt-oss-120b or a model available in your Groq account.'
          : status === 429 ? 'Provider rate limit or credit limit reached.' : 'Provider rejected the request. Check the model and API settings.', 502));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 128_000) { response.destroy(); fail(); }
        else chunks.push(chunk);
      });
      response.on('error', fail);
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown); }
        catch { reject(new AiError('Provider returned an invalid response.', 502)); }
      });
    });
    const deadline = setTimeout(() => { request.destroy(); fail(); }, 30_000);
    request.on('close', () => clearTimeout(deadline));
    request.on('timeout', () => { request.destroy(); fail(); });
    request.on('error', fail);
    request.end(JSON.stringify(body));
  });
}

const providerResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }) })).optional()
});
export function parseProviderJson(response: unknown): unknown {
  const parsed = providerResponseSchema.safeParse(response);
  if (!parsed.success) throw new AiError('Provider returned an unsupported response.', 502);
  const value = parsed.data;
  const content = value.choices?.[0]?.message.content
    ?? value.content?.filter(part => part.type === 'text').map(part => part.text || '').join('')
    ?? value.candidates?.[0]?.content.parts.map(part => part.text || '').join('');
  try { return JSON.parse((content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) as unknown; }
  catch { throw new AiError('Provider did not return the requested JSON output.', 502); }
}
