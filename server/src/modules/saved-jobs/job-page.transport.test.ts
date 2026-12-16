import assert from 'node:assert/strict';
import test from 'node:test';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { gzipSync, deflateSync, brotliCompressSync } from 'node:zlib';
import type { IncomingMessage } from 'node:http';
import { fetchJobPage, fetchJobJson, validateJobPageUrl, isPublicJobPageAddress, JobPageError } from './job-page.transport.js';

test('NAT64 accepts only the well-known prefix with a public embedded IPv4 target', () => {
  for (const address of ['8.8.8.8', '64:ff9b::808:808', '64:ff9b::8.8.8.8', '0064:ff9b:0:0:0:0:d1b1:a941', '2606:4700:4700::1111']) {
    assert.equal(isPublicJobPageAddress(address), true, address);
  }
  for (const address of ['127.0.0.1', '64:ff9b::127.0.0.1', '64:ff9b::a00:1', '64:ff9b::169.254.169.254',
    '64:ff9b::192.168.1.1', '64:ff9b::192.0.2.1', '64:ff9b::198.18.0.1', '64:ff9b::1', '64:ff9b::',
    '64:ff9b:1::808:808', '64:ff9b::1:808:808', '::ffff:8.8.8.8', 'fc00::1', 'fe80::1', 'not-an-address']) {
    assert.equal(isPublicJobPageAddress(address), false, address);
  }
});

test('job links reject private hosts, non-HTTPS schemes, embedded credentials and nonstandard ports before fetching', () => {
  for (const value of ['http://company.com/job', 'file:///etc/passwd', 'https://127.0.0.1/job', 'https://[::1]/job',
    'https://2130706433/job', 'https://localhost/job', 'https://company.local/job', 'https://internal./job',
    'https://user:password@company.com/job', 'https://company.com:8443/job']) assert.throws(() => validateJobPageUrl(value), value);
  assert.equal(validateJobPageUrl('https://careers.company.com/job?id=123#apply').href, 'https://careers.company.com/job?id=123');
});
test('job transport pins public DNS, validates each redirect and bounds response size and time', async t => {
  let addresses = [{ address: '127.0.0.1', family: 4 }]; let calls = 0; let destroyed = 0; let lookups = 0;
  let responses: Array<{ status: number; headers: Record<string, string>; body?: string | Buffer; timeout?: boolean }> = [];
  t.mock.method(dns, 'lookup', (async () => { lookups++; return addresses; }) as unknown as typeof dns.lookup);
  t.mock.method(https, 'request', ((url: URL, options: https.RequestOptions, receive: (response: IncomingMessage) => void) => {
    calls++; assert.equal(options.method, 'GET'); assert.equal(options.agent, false); assert.equal(url.protocol, 'https:');
    const headers = options.headers as Record<string, string>; assert.equal(headers.Authorization, undefined); assert.equal(headers.Cookie, undefined);
    assert.ok(options.lookup); options.lookup(url.hostname, { family: 4 }, (error, address) => { assert.equal(error, null); assert.equal(address, '8.8.8.8'); });
    const outgoing = Object.assign(new EventEmitter(), {
      destroy: () => { destroyed++; outgoing.emit('close'); },
      end: () => queueMicrotask(() => {
        const next = responses.shift(); assert.ok(next);
        if (next.timeout) { outgoing.emit('timeout'); return; }
        const response = Object.assign(new EventEmitter(), { statusCode: next.status, headers: next.headers, destroy: () => {} });
        receive(response as unknown as IncomingMessage);
        if (next.body) response.emit('data', Buffer.from(next.body));
        response.emit('end'); outgoing.emit('close');
      })
    }); return outgoing;
  }) as unknown as typeof https.request);
  await assert.rejects(fetchJobPage('https://company.example/job'), /public website/); assert.equal(calls, 0);
  addresses = [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }];
  await assert.rejects(fetchJobPage('https://company.example/job'), /public website/); assert.equal(calls, 0);
  addresses = [{ address: '64:ff9b::a00:1', family: 6 }, { address: '8.8.8.8', family: 4 }];
  await assert.rejects(fetchJobPage('https://company.example/job'), error => error instanceof JobPageError && error.reason === 'address'); assert.equal(calls, 0);
  addresses = [{ address: '8.8.8.8', family: 6 }];
  await assert.rejects(fetchJobPage('https://company.example/job'), /public website/); assert.equal(calls, 0);
  addresses = [{ address: '64:ff9b::808:808', family: 6 }, { address: '8.8.8.8', family: 4 }];
  responses = [{ status: 200, headers: { 'content-type': 'text/html' }, body: '<title>Workday job</title>' }];
  assert.match(await fetchJobPage('https://company.example/job'), /Workday job/); assert.equal(calls, 1);
  addresses = [{ address: '8.8.8.8', family: 4 }];
  responses = [{ status: 302, headers: { location: 'https://127.0.0.1/private' } }];
  await assert.rejects(fetchJobPage('https://company.example/job'), /public HTTPS/); assert.equal(calls, 2);
  responses = [{ status: 302, headers: { location: '/real-job' } }, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<title>Developer</title>' }];
  const before = lookups; assert.match(await fetchJobPage('https://company.example/job'), /Developer/); assert.equal(lookups - before, 2);
  responses = [{ status: 200, headers: { 'content-type': 'text/html' }, body: 'x'.repeat(1_000_001) }];
  await assert.rejects(fetchJobPage('https://company.example/large'), /too large/);
  responses = [{ status: 403, headers: { 'content-type': 'text/html' }, body: 'blocked' }];
  await assert.rejects(fetchJobPage('https://company.example/blocked'), error => error instanceof JobPageError && error.reason === 'blocked');
  responses = [{ status: 429, headers: { 'content-type': 'text/html' } }];
  await assert.rejects(fetchJobPage('https://company.example/limited'), error => error instanceof JobPageError && error.reason === 'rate-limit');
  responses = [{ status: 200, headers: { 'content-type': 'application/pdf' } }];
  await assert.rejects(fetchJobPage('https://company.example/file'), error => error instanceof JobPageError && error.reason === 'format');
  responses = [{ status: 404, headers: { 'content-type': 'text/html' } }];
  await assert.rejects(fetchJobPage('https://company.example/closed'), error => error instanceof JobPageError && error.reason === 'unavailable');
  responses = [{ status: 200, headers: { 'content-type': 'text/html', 'content-length': '1000001' } }];
  await assert.rejects(fetchJobPage('https://company.example/large'), error => error instanceof JobPageError && error.reason === 'too-large');
  responses = [{ status: 200, headers: {}, timeout: true }];
  await assert.rejects(fetchJobPage('https://company.example/slow'), error => error instanceof JobPageError && error.reason === 'timeout'); assert.ok(destroyed >= 2);
  responses = [{ status: 302, headers: { location: '/loop' } }];
  await assert.rejects(fetchJobPage('https://company.example/loop'), /repeatedly/);
  for (const [encoding, compress] of [['gzip', gzipSync], ['deflate', deflateSync], ['br', brotliCompressSync]] as const) {
    responses = [{ status: 200, headers: { 'content-type': 'text/html', 'content-encoding': encoding }, body: compress(Buffer.from('<h1>Ingénieur</h1>')) }];
    assert.equal(await fetchJobPage('https://company.example/compressed'), '<h1>Ingénieur</h1>');
    responses = [{ status: 200, headers: { 'content-type': 'text/html', 'content-encoding': encoding }, body: compress(Buffer.from('x'.repeat(1_000_001))) }];
    await assert.rejects(fetchJobPage('https://company.example/expanded'), error => error instanceof JobPageError && error.reason === 'too-large');
  }
  responses = [{ status: 200, headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' }, body: 'not a gzip stream' }];
  await assert.rejects(fetchJobPage('https://company.example/corrupt'), error => error instanceof JobPageError && error.reason === 'format');
  responses = [{ status: 200, headers: { 'content-type': 'text/html; charset=windows-1252' }, body: Buffer.from('<h1>Développeur</h1>', 'latin1') }];
  assert.equal(await fetchJobPage('https://company.example/charset'), '<h1>Développeur</h1>');
  responses = [{ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<meta charset="windows-1252"><h1>Développeur</h1>', 'latin1') }];
  assert.match(await fetchJobPage('https://company.example/meta-charset'), /Développeur/);
  responses = [{ status: 200, headers: { 'content-type': 'text/html; charset=unknown-charset' }, body: '<h1>Role</h1>' }];
  await assert.rejects(fetchJobPage('https://company.example/bad-charset'), error => error instanceof JobPageError && error.reason === 'format');
  const payload = { id: 123, content: '<meta charset="windows-1252">Développeur' };
  responses = [{ status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: gzipSync(Buffer.from(JSON.stringify(payload))) }];
  assert.deepEqual(await fetchJobJson('https://boards-api.greenhouse.io/v1/boards/example/jobs/123'), payload);
  responses = [{ status: 200, headers: { 'content-type': 'application/json' }, body: '{broken' }];
  await assert.rejects(fetchJobJson('https://company.example/bad-json'), error => error instanceof JobPageError && error.reason === 'format');
  responses = [{ status: 200, headers: { 'content-type': 'text/html' }, body: JSON.stringify(payload) }];
  await assert.rejects(fetchJobJson('https://company.example/wrong-format'), error => error instanceof JobPageError && error.reason === 'format');
  responses = [{ status: 302, headers: { location: 'https://other.example/job' } }];
  const beforeRedirect = calls;
  await assert.rejects(fetchJobJson('https://company.example/redirect-json'), error => error instanceof JobPageError && error.reason === 'redirect');
  assert.equal(calls - beforeRedirect, 1);
  const beforeExpired = calls;
  await assert.rejects(fetchJobJson('https://company.example/expired-budget', Date.now() - 1), error => error instanceof JobPageError && error.reason === 'timeout');
  assert.equal(calls, beforeExpired);
});
