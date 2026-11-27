import assert from 'node:assert/strict';
import test from 'node:test';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { aiOptionsSchema, isPublicAddress, parseProviderJson, providerRequest, requestProvider, validateProviderUrl } from './ai-provider.service.js';

test('provider adapters use the correct credential header, endpoint and output limit', () => {
  for (const provider of ['groq', 'openai', 'anthropic', 'gemini', 'compatible'] as const) {
    const request = providerRequest({ mode: 'byok', provider, model: 'fixture-model', apiKey: 'fixture-key', baseUrl: 'https://provider.example/v1' }, 'system', 'prompt', 600);
    assert.equal(request.endpoint.protocol, 'https:');
    assert.equal(request.endpoint.search, '');
    assert.equal(JSON.stringify(request.body).includes('fixture-key'), false);
    const body = request.body as Record<string, unknown>;
    if (provider === 'anthropic') {
      assert.equal(request.headers['x-api-key'], 'fixture-key');
      assert.equal(body.max_tokens, 600);
    } else if (provider === 'gemini') {
      assert.equal(request.headers['x-goog-api-key'], 'fixture-key');
      assert.equal((body.generationConfig as { maxOutputTokens: number }).maxOutputTokens, 600);
    } else {
      assert.equal(request.headers.authorization, 'Bearer fixture-key');
      assert.equal(body[provider === 'compatible' ? 'max_tokens' : 'max_completion_tokens'], 600);
    }
  }
});

test('custom providers reject private, metadata, tunnelling and non-HTTPS targets', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '198.18.0.1', '192.0.2.1', '203.0.113.1', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1', '2001:db8::1', '2002:7f00:1::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  for (const target of ['http://provider.example/v1', 'https://localhost/v1', 'https://127.0.0.1/v1',
    'https://[::1]/v1', 'https://provider.example:8443/v1', 'https://user:password@provider.example/v1', 'https://provider.example/v1?key=secret']) {
    assert.throws(() => validateProviderUrl(new URL(target)));
  }
  validateProviderUrl(new URL('https://provider.example/v1/chat/completions'));
  assert.equal(aiOptionsSchema.safeParse({ mode: 'byok', provider: 'groq', model: 'model', apiKey: 'key\r\nInjected:yes' }).success, false);
});

test('provider outputs are parsed across all formats and malformed output is rejected', () => {
  for (const response of [
    { choices: [{ message: { content: '{"ok":true}' } }] },
    { content: [{ type: 'text', text: '```json\n{"ok":true}\n```' }] },
    { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }
  ]) assert.deepEqual(parseProviderJson(response), { ok: true });
  assert.throws(() => parseProviderJson({ choices: [{ message: { content: 'not json' } }] }));
});

test('transport rejects private DNS, pins the validated address, and never follows redirects', async t => {
  let address = '127.0.0.1';
  let calls = 0;
  t.mock.method(dns, 'lookup', (async () => [{ address, family: 4 }]) as unknown as typeof dns.lookup);
  t.mock.method(https, 'request', ((url: URL, options: https.RequestOptions, receive: (response: IncomingMessage) => void) => {
    calls++;
    assert.equal(url.hostname, 'provider.example');
    assert.equal(options.family, 4);
    assert.ok(options.lookup);
    options.lookup('provider.example', { family: 4 }, (error, resolved) => {
      assert.equal(error, null);
      assert.equal(resolved, '8.8.8.8');
    });
    const outgoing = Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => {
        const response = Object.assign(new EventEmitter(), { statusCode: 302, destroy: () => {} });
        receive(response as unknown as IncomingMessage);
        outgoing.emit('close');
      }),
      destroy: () => {}
    });
    return outgoing;
  }) as unknown as typeof https.request);
  const options = { mode: 'byok', provider: 'compatible', model: 'fixture', apiKey: 'fixture-key', baseUrl: 'https://provider.example/v1' } as const;
  await assert.rejects(requestProvider(options, 'system', 'prompt', 100), /public addresses/);
  assert.equal(calls, 0);
  address = '8.8.8.8';
  await assert.rejects(requestProvider(options, 'system', 'prompt', 100), /rejected/);
  assert.equal(calls, 1);
});
