import { aiOptionsSchema, AiError, AiOptions, ByokOptions, parseProviderJson, requestProvider } from './ai-provider.service.js';
import { reserveAiBudget } from './ai-budget.service.js';

export async function generateAiJson(userId: string, input: AiOptions | undefined, system: string, prompt: string, maxTokens = 600): Promise<unknown> {
  const options = aiOptionsSchema.parse(input || { mode: 'free' });
  if (options.mode === 'template') return null;
  if (Buffer.byteLength(system + prompt, 'utf8') > 20_000) throw new AiError('AI input is too long. Shorten the notes or resume.');
  let provider: ByokOptions;
  if (options.mode === 'byok') provider = options;
  else {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) throw new AiError('Shared AI is unavailable. Use your own API key or a template.', 503);
    // Conservative reservation: input bytes + output ceiling + protocol overhead.
    // Failed provider attempts retain the reservation; no automatic billable retries.
    try { await reserveAiBudget(userId, Buffer.byteLength(system + prompt, 'utf8') + maxTokens + 1024); }
    catch (error) {
      if (error instanceof AiError) throw error;
      throw new AiError('Shared AI budget checks are unavailable. Use your own key or a template.', 503);
    }
    provider = { mode: 'byok' as const, provider: 'groq' as const, apiKey, model: process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b' };
  }
  return parseProviderJson(await requestProvider(provider, system, prompt, maxTokens));
}
