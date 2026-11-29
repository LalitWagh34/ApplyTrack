import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import * as provider from './ai-provider.service.js';

test('generation reserves shared budgets before calls and BYOK never uses the shared key or falls back', async t => {
  const originalKey = process.env.GROQ_API_KEY;
  const originalModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'shared-fixture';
  process.env.GROQ_MODEL = '';
  t.after(() => {
    if (originalKey === undefined) Reflect.deleteProperty(process.env, 'GROQ_API_KEY');
    else process.env.GROQ_API_KEY = originalKey;
    if (originalModel === undefined) Reflect.deleteProperty(process.env, 'GROQ_MODEL');
    else process.env.GROQ_MODEL = originalModel;
  });
  const events: string[] = [];
  let denied = false;
  let providerFails = false;
  const stubs: Array<[string, unknown]> = [
    ['./ai-budget.service.js', { reserveAiBudget: async (_id: string, tokens: number) => {
      events.push('reserve'); assert.ok(tokens > 600);
      if (denied) throw new provider.AiError('Allowance exhausted', 429);
    } }],
    ['./ai-provider.service.js', { ...provider, requestProvider: async (options: provider.ByokOptions) => {
      if (options.apiKey === 'shared-fixture') assert.equal(options.model, 'openai/gpt-oss-120b');
      events.push(options.apiKey);
      if (providerFails) throw new provider.AiError('Provider failed', 502);
      return { choices: [{ message: { content: '{"ok":true}' } }] };
    } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports;
    require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./ai-generation.service.js');
  Reflect.deleteProperty(require.cache, id);
  t.after(() => { Reflect.deleteProperty(require.cache, id); });
  const { generateAiJson } = require('./ai-generation.service.js') as typeof import('./ai-generation.service.js');
  assert.equal(await generateAiJson('a', { mode: 'template' }, 'system', 'prompt'), null);
  assert.deepEqual(events, []);
  assert.deepEqual(await generateAiJson('a', { mode: 'free' }, 'system', 'prompt'), { ok: true });
  assert.deepEqual(events, ['reserve', 'shared-fixture']);
  events.length = 0;
  denied = true;
  await assert.rejects(generateAiJson('a', { mode: 'free' }, 'system', 'prompt'), /Allowance exhausted/);
  assert.deepEqual(events, ['reserve']);
  events.length = 0;
  const byok: provider.ByokOptions = { mode: 'byok', provider: 'openai', model: 'fixture', apiKey: 'owned-fixture' };
  await generateAiJson('a', byok, 'system', 'prompt');
  assert.deepEqual(events, ['owned-fixture']);
  events.length = 0;
  providerFails = true;
  await assert.rejects(generateAiJson('a', byok, 'system', 'prompt'), /Provider failed/);
  assert.deepEqual(events, ['owned-fixture']);
  events.length = 0;
  await assert.rejects(generateAiJson('a', byok, 'system', 'x'.repeat(20_001)), /too long/);
  assert.deepEqual(events, []);
});
