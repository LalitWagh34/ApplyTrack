import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

// Exercise the actual browser modules offline without installing a DOM/test
// framework or writing generated test bundles into the source tree.
function moduleUrl(relativePath, replacements = []) {
  let source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(output).toString('base64')}`;
}

const cacheUrl = moduleUrl('../src/features/applications/cache/applicationsCache.ts');
const { createApplicationsCache, applicationsCache, getCacheUserId } = await import(cacheUrl);
const configUrl = `data:text/javascript;base64,${Buffer.from(`export const API_ENDPOINTS = {
  APPLICATIONS: '/api/v1/applications',
  SAVED_JOBS: '/api/v1/saved-jobs',
  PROFILE: '/api/v1/profile',
  AUTH: { ME: '/api/v1/auth/me', LOGOUT: '/api/v1/auth/logout', EXCHANGE: '/api/v1/auth/exchange' }
};`).toString('base64')}`;
const { applicationsApi, ApplicationConflictError } = await import(moduleUrl('../src/features/applications/api/applicationsApi.ts', [
  ["from '../cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`]
]));
const aiSettingsUrl = moduleUrl('../src/features/ai/aiSettings.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]]);
const { aiSettings } = await import(aiSettingsUrl);
const savedTypesUrl = moduleUrl('../src/features/saved-jobs/savedJobs.types.ts');
const jobCaptureUrl = moduleUrl('../src/features/saved-jobs/jobCapture.ts', [["from './savedJobs.types.js'", `from '${savedTypesUrl}'`]]);
const jobTextCaptureUrl = moduleUrl('../src/features/saved-jobs/jobTextCapture.ts', [["from './savedJobs.types.js'", `from '${savedTypesUrl}'`]]);
const { detectJobProvider, parsePastedJobText } = await import(jobTextCaptureUrl);
const savedCacheUrl = moduleUrl('../src/features/saved-jobs/savedJobsCache.ts', [
  ["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from './savedJobs.types.js'", `from '${savedTypesUrl}'`]
]);
const { savedJobsCache } = await import(savedCacheUrl);
const { savedJobsApi } = await import(moduleUrl('../src/features/saved-jobs/savedJobsApi.ts', [
  ["from './jobCapture.js'", `from '${jobCaptureUrl}'`],
  ["from '../ai/aiSettings.js'", `from '${aiSettingsUrl}'`],
  ["from '../../config/api.config.js'", `from '${configUrl}'`],
  ["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from './savedJobsCache.js'", `from '${savedCacheUrl}'`],
  ["from './savedJobs.types.js'", `from '${savedTypesUrl}'`]
]));
const deletionUrl = moduleUrl('../src/features/profile/api/accountDeletionApi.ts', [
  ["from '../../saved-jobs/savedJobsCache.js'", `from '${savedCacheUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`],
  ["from '../../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../ai/aiSettings.js'", `from '${aiSettingsUrl}'`]
]);
const { accountDeletionApi } = await import(deletionUrl);
const { authApi, getCachedSessionUser } = await import(moduleUrl('../src/features/auth/api/authApi.ts', [
  ["from '../../saved-jobs/savedJobsCache.js'", `from '${savedCacheUrl}'`],
  ["from '../../profile/api/accountDeletionApi.js'", `from '${deletionUrl}'`],
  ["from '../../ai/aiSettings.js'", `from '${moduleUrl('../src/features/ai/aiSettings.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]])}'`],
  ["from '../../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`]
]));

class MemoryStorage {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function token(userId, exp = Math.floor(Date.now() / 1000) + 3600) {
  return `header.${Buffer.from(JSON.stringify({ userId, exp })).toString('base64url')}.signature`;
}

function application(id, changes = {}) {
  return {
    id, companyName: `Company ${id}`, roleTitle: 'Developer', status: 'APPLIED', priority: 'MEDIUM',
    appliedDate: '2026-11-01T00:00:00.000Z', followUpCount: 0, hasReply: false, ...changes
  };
}

function list(...applications) { return { applications, totalCount: applications.length }; }
function response(data, status = 200) { return new Response(JSON.stringify({ data }), { status }); }
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function browser(t, userId = 'account-a') {
  const storage = new MemoryStorage();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    applicationsCache.clear();
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  storage.setItem('applytrack_token', token(userId));
  storage.setItem('applytrack_user', JSON.stringify({ id: userId, email: `${userId}@example.test` }));
  applicationsCache.clear();
  // Every test replaces fetch. Unexpected requests fail instead of reaching a network.
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected fetch'); });
  return storage;
}

test('sign-in exchange separates expired codes from outages and malformed responses', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ code: 'AUTH_DATABASE_UNAVAILABLE' }), { status: 503 }));
  await assert.rejects(authApi.exchangeCode('fixture'), /application database/);
  fetch.mock.mockImplementation(async () => new Response('upstream proxy failure', { status: 502 }));
  await assert.rejects(authApi.exchangeCode('fixture'), /temporarily unavailable/);
  fetch.mock.mockImplementation(async () => new Response('{}', { status: 401 }));
  await assert.rejects(authApi.exchangeCode('fixture'), /expired or was already used/);
  fetch.mock.mockImplementation(async () => new Response('{}', { status: 429 }));
  await assert.rejects(authApi.exchangeCode('fixture'), /Too many sign-in attempts/);
  fetch.mock.mockImplementation(async () => { throw new Error('private network details'); });
  await assert.rejects(authApi.exchangeCode('fixture'), /Unable to reach the sign-in server/);
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ data: { token: 42 } })));
  await assert.rejects(authApi.exchangeCode('fixture'), /invalid response/);
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ data: { token: 'fixture-session' } })));
  assert.equal(await authApi.exchangeCode('fixture'), 'fixture-session');
});

test('application read freshness distinguishes a server result from offline fallback and never crosses accounts', async t => {
  const storage = browser(t);
  assert.equal(applicationsApi.getListReadState(), null);
  t.mock.method(globalThis, 'fetch', async () => response(list(application('a'))));
  await applicationsApi.list();
  const verified = applicationsApi.getListReadState(); assert.equal(verified.source, 'server'); assert.equal(verified.failedRefresh, false); assert.ok(Number.isFinite(Date.parse(verified.verifiedAt)));
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Offline fixture'); });
  await applicationsApi.list(); const cached = applicationsApi.getListReadState(); assert.equal(cached.source, 'cache'); assert.equal(cached.failedRefresh, true); assert.equal(cached.verifiedAt, verified.verifiedAt);
  storage.setItem('applytrack_token', token('account-b')); storage.setItem('applytrack_user', JSON.stringify({ id: 'account-b' }));
  assert.equal(applicationsApi.getListReadState(), null);
});

function savedJob(id, changes = {}) {
  return { id, companyName: 'Example', roleTitle: 'Engineer', jobUrl: 'https://example.test/job/1', location: null,
    salaryRange: null, priority: 'MEDIUM', deadline: null, applicationId: null, appliedAt: null,
    createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z', ...changes };
}

test('mobile sharing captures links embedded in text without inventing a role or accepting unsafe URLs', async () => {
  const { parseSharedJob } = await import(jobCaptureUrl);
  assert.deepEqual(parseSharedJob({ title: 'Frontend Engineer', text: 'Check out this job at Acme: https://www.linkedin.com/jobs/view/123?trackingId=abc' }),
    { companyName: 'Acme', roleTitle: 'Frontend Engineer', jobUrl: 'https://www.linkedin.com/jobs/view/123?trackingId=abc' });
  assert.deepEqual(parseSharedJob({ title: 'Developer at Example | Careers', url: 'https://example.com/careers/42' }),
    { companyName: 'Example', roleTitle: 'Developer', jobUrl: 'https://example.com/careers/42' });
  assert.equal(parseSharedJob({ text: 'See this posting (https://example.com/jobs/1).' }).jobUrl, 'https://example.com/jobs/1');
  assert.equal(parseSharedJob({ url: 'https://example.com/jobs/1' }).roleTitle, '');
  assert.equal(parseSharedJob({ url: 'javascript:alert(1)' }).jobUrl, '');
  assert.equal(parseSharedJob({ url: 'https://name:password@example.com/jobs' }).jobUrl, '');
});

test('imported suggestions preserve typed fields, notes, priority and the original shared link', async () => {
  const { mergeJobPreview, clearImportedJobFields } = await import(jobCaptureUrl);
  const fields = { companyName: 'My edited company', roleTitle: 'Shared title', jobUrl: 'https://example.com/original', location: '', salaryRange: '', deadline: '', jobDescription: '', notes: 'Private notes', priority: 'HIGH' };
  const preview = { status: 'extracted', source: 'structured-data', message: 'Review', fields: { jobUrl: 'https://example.com/redirect', companyName: 'Extracted company', roleTitle: 'Developer', location: 'Remote' } };
  const result = mergeJobPreview(fields, preview, new Set(['companyName']));
  assert.equal(result.companyName, 'My edited company'); assert.equal(result.roleTitle, 'Developer'); assert.equal(result.location, 'Remote');
  assert.equal(result.jobUrl, fields.jobUrl); assert.equal(result.notes, fields.notes); assert.equal(result.priority, 'HIGH');
  const changedLink = clearImportedJobFields(result, preview.fields, new Set(['companyName']));
  assert.equal(changedLink.roleTitle, ''); assert.equal(changedLink.location, ''); assert.equal(changedLink.companyName, fields.companyName);
  assert.equal(changedLink.notes, fields.notes); assert.equal(changedLink.priority, fields.priority);
});

test('provider detection recognizes exact job-site hosts without treating lookalikes as supported providers', () => {
  const cases = [
    ['https://nvidia.wd5.myworkdayjobs.com/en-US/Careers/job/1', 'workday'],
    ['https://job-boards.greenhouse.io/example/jobs/1', 'greenhouse'],
    ['https://jobs.lever.co/example/1', 'lever'], ['https://jobs.eu.lever.co/example/1', 'lever'],
    ['https://www.linkedin.com/jobs/view/1', 'linkedin'], ['https://www.indeed.com/viewjob?jk=1', 'indeed']
  ];
  for (const [url, id] of cases) assert.equal(detectJobProvider(url)?.id, id);
  for (const url of ['https://myworkdayjobs.com.attacker.example/job', 'https://fakegreenhouse.io/job',
    'https://jobs.lever.co.attacker.example/job', 'https://linkedin.com.attacker.example/job',
    'https://name:password@nvidia.wd5.myworkdayjobs.com/job', 'javascript:alert(1)', '', 'https://company.example/jobs/1']) {
    assert.equal(detectJobProvider(url), null, url);
  }
});

test('pasted labels extract bounded suggestions and retain the original text as the description', () => {
  const raw = 'Job title: Software Engineer\nCompany: Example\nLocation: Remote / Pune\nSalary: INR 1200000–1800000 YEAR\nApplication deadline: 2027-01-31\n\nDescription\nBuild useful tools.\nNotes: Do not import this as private notes\nPriority: LOW';
  const preview = parsePastedJobText(raw);
  assert.deepEqual(preview.fields, { companyName: 'Example', roleTitle: 'Software Engineer', location: 'Remote / Pune',
    salaryRange: 'INR 1200000–1800000 YEAR', deadline: '2027-01-31', jobDescription: raw });
  assert.equal('notes' in preview.fields, false); assert.equal('priority' in preview.fields, false); assert.equal('jobUrl' in preview.fields, false);
  assert.match(preview.message, /Review the form/);
});

test('a Workday-style copied heading works without guessing employer, salary or a deadline', () => {
  const raw = 'Technical Program Management Intern - Summer 2027\nApply\nlocations\nUS, CA, Santa Clara\ntime type\nFull time\nposted on\nPosted Today\njob requisition id\nJR2026667\nJob description\nOur work at NVIDIA helps engineers build useful tools.';
  const fields = parsePastedJobText(raw).fields;
  assert.equal(fields.roleTitle, 'Technical Program Management Intern - Summer 2027');
  assert.equal(fields.location, 'US, CA, Santa Clara');
  assert.equal(fields.companyName, undefined); assert.equal(fields.salaryRange, undefined); assert.equal(fields.deadline, undefined);
  assert.equal(fields.jobDescription, raw);
  assert.equal(parsePastedJobText('Frontend Engineer at Acme\nDescription\nBuild apps.').fields.companyName, 'Acme');
  assert.equal(parsePastedJobText('Acme is hiring Backend Developer\nDescription\nBuild services.').fields.roleTitle, 'Backend Developer');
});

test('uncertain body prose, neighboring labels, ambiguous dates and multiple jobs never invent missing details', () => {
  assert.equal(parsePastedJobText('Responsibilities\nLead a team of engineers and designers.').fields.roleTitle, undefined);
  assert.equal(parsePastedJobText('Looking for a software engineer to build useful tools').fields.roleTitle, undefined);
  assert.equal(parsePastedJobText('Lead a team of designers').fields.roleTitle, undefined);
  assert.equal(parsePastedJobText('Company\nAcme Management\nDescription\nOur team is growing.').fields.roleTitle, undefined);
  assert.equal(parsePastedJobText('Job title:\nCompany: Acme\nDescription\nBuild apps.').fields.roleTitle, undefined);
  for (const value of ['2027-02-30', '01/02/2027', 'Tomorrow']) assert.equal(parsePastedJobText('Deadline: ' + value).fields.deadline, undefined);
  assert.equal(parsePastedJobText('Closing date: 2028-02-29').fields.deadline, '2028-02-29');
  assert.equal(parsePastedJobText('Salary: Competitive\nDate posted: 2027-01-01').fields.salaryRange, undefined);
  const several = parsePastedJobText('Job title: Engineer\nCompany: One\nJob title: Designer\nCompany: Two');
  assert.deepEqual(Object.keys(several.fields), ['jobDescription']); assert.match(several.message, /several jobs/);
  assert.deepEqual(parsePastedJobText('  ').fields, {});
  assert.ok(parsePastedJobText('x'.repeat(25000)).fields.jobDescription.length <= 20000);
});

test('text suggestions share manual-edit protection and cannot replace an original job link or priority', async () => {
  const { mergeJobPreview } = await import(jobCaptureUrl);
  const current = { companyName: 'My company', roleTitle: '', jobUrl: 'https://example.com/original', location: '', salaryRange: '', deadline: '',
    jobDescription: 'My edited description', notes: 'Private notes', priority: 'HIGH' };
  const result = mergeJobPreview(current, parsePastedJobText('Job title: Developer\nCompany: Imported company\nLocation: Remote'), new Set(['companyName', 'jobDescription']));
  assert.equal(result.companyName, current.companyName); assert.equal(result.jobDescription, current.jobDescription);
  assert.equal(result.roleTitle, 'Developer'); assert.equal(result.location, 'Remote');
  assert.equal(result.jobUrl, current.jobUrl); assert.equal(result.priority, 'HIGH'); assert.equal(result.notes, 'Private notes');
});

test('job preview sends JSON once, supports cancellation and leaves saved-job and application caches unchanged', async t => {
  browser(t); savedJobsCache.clearAll(); const snapshot = savedJobsCache.capture(); savedJobsCache.write(snapshot, [savedJob('one')]);
  const applicationSession = applicationsCache.getSession(); const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/v1/saved-jobs/preview'); assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/json'); assert.equal(options.signal.aborted, false);
    assert.deepEqual(JSON.parse(options.body), { jobUrl: 'https://example.com/jobs/1' });
    return response({ status: 'unavailable', source: 'link', fields: { jobUrl: 'https://example.com/jobs/1' }, message: 'Keep the link' });
  });
  assert.equal((await savedJobsApi.preview('https://example.com/jobs/1', controller.signal)).status, 'unavailable');
  assert.equal(savedJobsCache.current(snapshot), true); assert.equal(applicationsCache.isCurrent(applicationSession), true);
  assert.equal(savedJobsCache.read()[0].id, 'one');
});

test('a stalled preview aborts after 20 seconds without changing either cache', async t => {
  browser(t); savedJobsCache.clearAll(); const snapshot = savedJobsCache.capture(); savedJobsCache.write(snapshot, [savedJob('one')]);
  const session = applicationsCache.getSession();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let lookupSignal;
  t.mock.method(globalThis, 'fetch', (_url, options) => new Promise((_resolve, reject) => {
    lookupSignal = options.signal;
    lookupSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const pending = savedJobsApi.preview('https://example.com/jobs/1');
  const rejected = assert.rejects(pending, error => error.status === 408 && /took too long/.test(error.message));
  t.mock.timers.tick(19_999); assert.equal(lookupSignal.aborted, false);
  t.mock.timers.tick(1); await rejected; assert.equal(lookupSignal.aborted, true);
  assert.equal(savedJobsCache.current(snapshot), true); assert.equal(applicationsCache.isCurrent(session), true);
  assert.equal(savedJobsCache.read()[0].id, 'one');
});

test('changing a link cancels its lookup without reporting a timeout', async t => {
  browser(t); const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const pending = savedJobsApi.preview('https://example.com/jobs/1', controller.signal);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort(); await rejected;
});

test('browser connection failures have a useful message without exposing raw diagnostics', async t => {
  browser(t);
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('private transport detail'); });
  await assert.rejects(savedJobsApi.preview('https://example.com/jobs/1'), error => error.status === 503
    && /could not reach ApplyTrack/.test(error.message) && !/private transport detail|sign-in/.test(error.message));
});

async function jobEditorHarness(t, initial = {}) {
  const storage = browser(t); savedJobsCache.clearAll();
  const fixture = { slots: [], cursor: 0, creates: [], saved: 0, preview: async () => ({}), aiCalls: [],
    previewTextWithAi: async () => ({}),
    create: async (input, id) => { fixture.creates.push({ input, id }); return { id: 'saved-fixture' }; } };
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__jobEditorFixture');
  Object.defineProperty(globalThis, '__jobEditorFixture', { configurable: true, value: fixture });
  t.after(() => previous ? Object.defineProperty(globalThis, '__jobEditorFixture', previous) : Reflect.deleteProperty(globalThis, '__jobEditorFixture'));
  const asModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const react = import.meta.resolve('react');
  const hooks = asModule(`export * from '${react}';export {default} from '${react}';
    export const useState=initial=>{const h=globalThis.__jobEditorFixture;const i=h.cursor++;if(!h.slots[i])h.slots[i]={value:typeof initial==='function'?initial():initial};return [h.slots[i].value,value=>{h.slots[i].value=typeof value==='function'?value(h.slots[i].value):value}];};
    export const useRef=initial=>{const h=globalThis.__jobEditorFixture;const i=h.cursor++;if(!h.slots[i])h.slots[i]={current:initial};return h.slots[i];};
    export const useEffect=()=>{};`);
  const { SavedJobEditor } = await import(moduleUrl('../src/features/saved-jobs/SavedJobEditor.tsx', [
    ["from 'react'", `from '${hooks}'`],
    ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`],
    ["from '../../hooks/useDialogFocus.js'", `from '${asModule('export const useDialogFocus=()=>({current:null});')}'`],
    ["from './savedJobsApi.js'", `from '${asModule('export class SavedJobsApiError extends Error{};export const savedJobsApi={preview:(...args)=>globalThis.__jobEditorFixture.preview(...args),previewTextWithAi:(...args)=>{globalThis.__jobEditorFixture.aiCalls.push(args);return globalThis.__jobEditorFixture.previewTextWithAi(...args)},create:(...args)=>globalThis.__jobEditorFixture.create(...args)};')}'`],
    ["from './savedJobsCache.js'", `from '${savedCacheUrl}'`],
    ["from './jobCapture.js'", `from '${jobCaptureUrl}'`],
    ["from './jobTextCapture.js'", `from '${jobTextCaptureUrl}'`],
    ["from './savedJobs.types.js'", `from '${savedTypesUrl}'`]
  ]));
  const elements = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(elements) : [node, ...elements(node.props?.children)];
  const text = node => node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node);
  const render = () => { fixture.cursor = 0; return SavedJobEditor({ job: null, initial: { companyName: 'Shared company', roleTitle: '', jobUrl: 'https://example.com/job', notes: 'Private notes', priority: 'HIGH', ...initial }, onClose() {}, onSaved() { fixture.saved++; }, onOpenMatch() {} }); };
  return { fixture, storage, render, elements, text };
}

test('the job editor shows the actual preview outcome, retains manual edits and recovers after a failed lookup', async t => {
  const { fixture, render, elements, text } = await jobEditorHarness(t);
  let tree = render();
  const company = elements(tree).find(node => node.type === 'input' && node.props.value === 'Shared company');
  company.props.onChange({ target: { value: 'My edited company' } });
  const gate = deferred(); fixture.preview = () => gate.promise;
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  tree = render(); assert.ok(text(tree).includes('Getting details'));
  gate.resolve({ status: 'extracted', source: 'structured-data', message: 'Job details found. Review them before saving.', fields: { jobUrl: 'https://example.com/redirect', companyName: 'Imported company', roleTitle: 'Developer' } });
  await Promise.resolve(); await Promise.resolve(); tree = render();
  const status = elements(tree).find(node => node.props?.role === 'status');
  assert.equal(text(status), 'Job details found. Review them before saving.');
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'My edited company'));
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'Developer'));
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'https://example.com/job'));
  assert.ok(elements(tree).some(node => node.type === 'textarea' && node.props.value === 'Private notes'));
  assert.ok(elements(tree).some(node => node.type === 'select' && node.props.value === 'HIGH'));
  fixture.preview = async () => { throw new Error('Getting job details took too long. Try again.'); };
  elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.disabled, false);
  assert.equal(text(elements(tree).find(node => node.props?.role === 'status')), 'Getting job details took too long. Try again.');
});

test('changing the posting clears old pasted text, suggestions and coverage but preserves manual entries', async t => {
  const { render, elements, text } = await jobEditorHarness(t);
  let tree = render();
  elements(tree).find(node => node.type === 'button' && text(node) === 'Paste job details instead').props.onClick();
  tree = render();
  elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'Company: Old employer\nJob title: Old Engineer\nLocation: Old town' } });
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.onClick();
  tree = render();
  assert.ok(text(tree).includes('Found: Company, Role, Location, Description'));
  assert.ok(text(tree).includes('Not found: Salary, Deadline'));
  elements(tree).find(node => node.type === 'input' && node.props.value === 'Old employer').props.onChange({ target: { value: 'My company edit' } });
  tree = render();
  elements(tree).find(node => node.type === 'input' && node.props.type === 'url').props.onChange({ target: { value: 'https://example.com/another-job' } });
  tree = render();
  assert.equal(elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.value, '');
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.disabled, true);
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'My company edit'));
  assert.ok(!elements(tree).some(node => node.props?.value === 'Old Engineer' || node.props?.value === 'Old town'));
  assert.ok(!elements(tree).some(node => node.props?.['aria-label'] === 'Imported job fields'));
  assert.ok(elements(tree).some(node => node.type === 'textarea' && node.props.value === 'Private notes'));
});

test('a link change fences a late result and only the current page-content preview is applied', async t => {
  const { fixture, render, elements, text } = await jobEditorHarness(t);
  const gate = deferred(); let signal;
  fixture.preview = (_url, incoming) => { signal = incoming; return gate.promise; };
  let tree = render();
  elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  tree = render(); elements(tree).find(node => node.type === 'input' && node.props.type === 'url').props.onChange({ target: { value: 'https://example.com/new-job' } });
  assert.equal(signal.aborted, true);
  gate.resolve({ status: 'partial', source: 'page-content', fields: { roleTitle: 'Wrong old role' }, message: 'Old page' });
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(!text(tree).includes('Old page'));
  assert.ok(!elements(tree).some(node => node.props?.value === 'Wrong old role'));
  fixture.preview = async () => ({ status: 'partial', source: 'page-content', fields: { jobUrl: 'https://example.com/new-job', roleTitle: 'New Engineer' }, message: 'Some details found (1/6 fields).' });
  elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(elements(tree).some(node => node.props?.value === 'New Engineer'));
  assert.ok(text(tree).includes('Found: Role'));
  assert.ok(elements(tree).some(node => node.props?.id === 'saved-job-pasted-text'));
});

test('preview validation accepts generic HTML results and rejects unknown extraction sources', async t => {
  browser(t);
  const result = { status: 'partial', source: 'page-content', fields: { jobUrl: 'https://example.com/job', roleTitle: 'Engineer' }, message: 'Review the details.' };
  t.mock.method(globalThis, 'fetch', async () => response(result));
  assert.equal((await savedJobsApi.preview('https://example.com/job')).source, 'page-content');
  result.source = 'platform-data';
  assert.equal((await savedJobsApi.preview('https://example.com/job')).source, 'platform-data');
  result.source = 'unknown-source';
  await assert.rejects(savedJobsApi.preview('https://example.com/job'), /could not be read/);
});

test('blocked imports expose safe original links and manual entry without losing pasted text', async t => {
  const url = 'https://careers.example/job/123?source=shared';
  const { fixture, render, elements, text } = await jobEditorHarness(t, { jobUrl: url });
  fixture.preview = async () => ({ status: 'unavailable', source: 'link', fields: { jobUrl: url }, message: 'The website restricted this lookup. Your link is kept.' });
  let tree = render();
  const original = elements(tree).find(node => node.type === 'a' && text(node).includes('Open original posting'));
  assert.equal(original.props.href, url); assert.equal(original.props.target, '_blank');
  assert.equal(original.props.rel, 'noopener noreferrer');
  assert.ok(!elements(tree).some(node => node.type === 'button' && text(node) === 'Enter details manually'));
  elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(elements(tree).some(node => node.props?.id === 'saved-job-pasted-text'));
  assert.ok(!text(tree).includes('Found: None'));
  elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'Text kept when switching to manual entry.' } });
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Enter details manually').props.onClick();
  tree = render(); assert.ok(!elements(tree).some(node => node.props?.id === 'saved-job-pasted-text'));
  elements(tree).find(node => node.type === 'button' && text(node) === 'Paste job details instead').props.onClick();
  tree = render(); assert.equal(elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.value, 'Text kept when switching to manual entry.');
  assert.equal(fixture.creates.length, 0);
  elements(tree).find(node => node.type === 'input' && node.props.type === 'url').props.onChange({ target: { value: 'javascript:alert(1)' } });
  tree = render(); assert.ok(!elements(tree).some(node => node.type === 'a' && text(node).includes('Open original posting')));
  assert.ok(!elements(tree).some(node => node.type === 'button' && text(node) === 'Enter details manually'));
});

test('partial imports offer manual entry while retaining found fields and original draft values', async t => {
  const { fixture, render, elements, text } = await jobEditorHarness(t);
  fixture.preview = async () => ({ status: 'partial', source: 'page-content', fields: { jobUrl: 'https://example.com/job', roleTitle: 'Engineer' }, message: 'Some details found (1/6 fields).' });
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(elements(tree).some(node => node.type === 'button' && text(node) === 'Enter details manually'));
  assert.ok(elements(tree).some(node => node.props?.value === 'Engineer'));
  assert.ok(elements(tree).some(node => node.props?.value === 'Private notes'));
  assert.match(text(tree), /Other details are optional/);
  assert.equal(fixture.creates.length, 0);
});

test('AI extraction is explicit, sends only selected job text and preserves manual fields without saving', async t => {
  const raw = 'Acme is hiring an Engineer. Build reliable software with our team.';
  const { fixture, render, elements, text } = await jobEditorHarness(t, { jobDescription: raw, location: 'Imported location' });
  let tree = render();
  assert.equal(fixture.aiCalls.length, 0);
  assert.match(text(tree), /sends the pasted text/); assert.match(text(tree), /may charge/);
  elements(tree).find(node => node.type === 'input' && node.props.value === 'Shared company').props.onChange({ target: { value: 'My company edit' } });
  const gate = deferred(); fixture.previewTextWithAi = () => gate.promise;
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use AI for missing details').props.onClick();
  tree = render(); assert.equal(fixture.aiCalls.length, 1); assert.equal(fixture.aiCalls[0][0], raw);
  assert.ok(!fixture.aiCalls[0][0].includes('Private notes')); assert.match(text(tree), /Extracting with AI/);
  gate.resolve({ status: 'extracted', source: 'ai-text', fields: { companyName: 'Acme', roleTitle: 'Engineer', location: 'Different AI location', jobDescription: raw }, message: 'Review AI suggestions.' });
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(elements(tree).some(node => node.props?.value === 'My company edit'));
  assert.ok(elements(tree).some(node => node.props?.value === 'Engineer'));
  assert.ok(elements(tree).some(node => node.props?.value === 'Imported location'));
  assert.ok(elements(tree).some(node => node.props?.value === 'Private notes'));
  assert.equal(fixture.creates.length, 0);
});

test('editing pasted text cancels AI and late suggestions cannot replace the new text', async t => {
  const { fixture, render, elements, text } = await jobEditorHarness(t);
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Paste job details instead').props.onClick();
  tree = render(); elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'Old posting with enough text for extraction.' } });
  const gate = deferred(); fixture.previewTextWithAi = () => gate.promise;
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use AI for missing details').props.onClick();
  const signal = fixture.aiCalls[0][1];
  tree = render(); elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'New posting text that should be kept.' } });
  assert.equal(signal.aborted, true);
  gate.resolve({ status: 'partial', source: 'ai-text', fields: { roleTitle: 'Wrong old role' }, message: 'Old result' });
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(!elements(tree).some(node => node.props?.value === 'Wrong old role'));
  assert.ok(elements(tree).some(node => node.props?.value === 'New posting text that should be kept.'));
  assert.equal(fixture.creates.length, 0);
});

test('AI errors preserve the draft, release the controls and permit local extraction without retrying AI', async t => {
  const raw = 'Company: Acme\nJob title: Engineer\nBuild reliable software with our team.';
  const { fixture, render, elements, text } = await jobEditorHarness(t);
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Paste job details instead').props.onClick();
  tree = render(); elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: raw } });
  fixture.previewTextWithAi = async () => { throw new Error('AI allowance reached. Use the local extractor.'); };
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use AI for missing details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.equal(fixture.aiCalls.length, 1); assert.match(text(tree), /AI allowance reached/);
  assert.ok(elements(tree).some(node => node.props?.value === raw));
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Use AI for missing details').props.disabled, false);
  elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.onClick();
  tree = render(); assert.ok(elements(tree).some(node => node.props?.value === 'Engineer'));
  assert.equal(fixture.aiCalls.length, 1); assert.equal(fixture.creates.length, 0);
});

test('AI API requests respect template mode, validate responses, keep caches intact and never retry', async t => {
  const storage = browser(t); savedJobsCache.clearAll();
  aiSettings.set({ mode: 'template' });
  let calls = 0; let updates = 0;
  t.mock.method(aiSettings, 'notifyUsageUpdated', () => { updates++; });
  const originalFetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.equal(body.consent, true); assert.deepEqual(body.ai, { mode: 'free' });
    assert.equal(body.text, 'Job posting text that needs extraction.'); assert.equal(body.notes, undefined);
    return response({ status: 'partial', source: 'ai-text', fields: { roleTitle: 'Engineer' }, message: 'Review' });
  });
  await assert.rejects(savedJobsApi.previewTextWithAi('Job posting text that needs extraction.'), /local extractor/);
  assert.equal(calls, 0);
  aiSettings.set({ mode: 'free' });
  const session = applicationsCache.getSession(); applicationsCache.write(session, { applications: [application('one')], totalCount: 1 });
  await savedJobsApi.previewTextWithAi('Job posting text that needs extraction.');
  assert.equal(calls, 1); assert.equal(updates, 1); assert.ok(applicationsCache.isCurrent(session));
  originalFetch.mock.mockImplementation(async () => { calls++; return response({ status: 'partial', source: 'ai-text', fields: { notes: 'Unsupported' }, message: 'Review' }); });
  await assert.rejects(savedJobsApi.previewTextWithAi('Job posting text that needs extraction.'), /invalid suggestions/);
  assert.equal(calls, 2);
  const gate = deferred(); originalFetch.mock.mockImplementation(async () => gate.promise);
  const pending = savedJobsApi.previewTextWithAi('Job posting text that needs extraction.');
  const rejected = assert.rejects(pending, /Account changed/);
  storage.setItem('applytrack_token', token('other-account'));
  gate.resolve(response({ status: 'partial', source: 'ai-text', fields: { roleTitle: 'Old account role' }, message: 'Review' }));
  await rejected;
});

test('a blocked link exposes local paste capture, fences a late lookup and saves only after review', async t => {
  const url = 'https://nvidia.wd5.myworkdayjobs.com/en-US/Careers/job/Intern_123';
  const { fixture, render, elements, text } = await jobEditorHarness(t, { jobUrl: url });
  let lookups = 0;
  fixture.preview = async () => { lookups++; return { status: 'unavailable', fields: { jobUrl: url }, message: 'The website is limiting requests.' }; };
  let tree = render();
  assert.ok(text(tree).includes('Workday link'));
  elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(elements(tree).some(node => node.props?.id === 'saved-job-pasted-text'));
  elements(tree).find(node => node.type === 'input' && node.props.value === 'Shared company').props.onChange({ target: { value: 'My employer edit' } });
  const gate = deferred(); let lookupSignal;
  fixture.preview = (_url, signal) => { lookups++; lookupSignal = signal; return gate.promise; };
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Get job details').props.onClick();
  const raw = 'Job title: Program Management Intern\nCompany: Imported employer\nLocation: Santa Clara\nDescription\nHelp the team build useful tools.';
  tree = render(); elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: raw } });
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.onClick();
  tree = render(); assert.equal(lookupSignal.aborted, true); assert.equal(lookups, 2); assert.equal(fixture.creates.length, 0);
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'My employer edit'));
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'Program Management Intern'));
  assert.ok(elements(tree).some(node => node.type === 'textarea' && node.props.value === raw));
  gate.resolve({ status: 'extracted', message: 'Late server result', fields: { jobUrl: url, roleTitle: 'Wrong late role', companyName: 'Wrong late company' } });
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.ok(!text(tree).includes('Late server result'));
  assert.ok(!elements(tree).some(node => node.props?.value === 'Wrong late role'));
  elements(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(fixture.creates.length, 1); assert.equal(fixture.saved, 1);
  assert.equal(fixture.creates[0].input.jobUrl, url);
  assert.equal(fixture.creates[0].input.companyName, 'My employer edit');
  assert.equal(fixture.creates[0].input.jobDescription, raw);
  assert.equal(fixture.creates[0].input.notes, 'Private notes'); assert.equal(fixture.creates[0].input.priority, 'HIGH');
});

test('paste capture works without a URL and cannot apply an old account draft after switching accounts', async t => {
  const { fixture, storage, render, elements, text } = await jobEditorHarness(t, { companyName: '', jobUrl: '' });
  fixture.preview = async () => { assert.fail('Local paste capture must not fetch a website'); };
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Paste job details instead').props.onClick();
  tree = render(); elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'Company: Acme\nJob title: Designer\nDescription\nCreate useful designs.' } });
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.onClick();
  tree = render(); assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'Designer'));
  assert.ok(elements(tree).some(node => node.type === 'input' && node.props.value === 'Acme'));
  assert.equal(fixture.creates.length, 0);
  elements(tree).find(node => node.props?.id === 'saved-job-pasted-text').props.onChange({ target: { value: 'Company: Old private employer\nJob title: Engineer' } });
  storage.setItem('applytrack_token', token('account-b'));
  tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Use pasted details').props.onClick();
  tree = render(); assert.ok(!elements(tree).some(node => node.props?.value === 'Old private employer'));
  elements(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await Promise.resolve(); assert.equal(fixture.creates.length, 0);
});

test('job preview rejects malformed responses and old-account results without modifying the new account', async t => {
  const storage = browser(t);
  t.mock.method(globalThis, 'fetch', async () => response({ status: 'extracted', fields: { jobUrl: 'javascript:alert(1)' } }));
  await assert.rejects(savedJobsApi.preview('https://example.com/job'), /could not be read/);
  const gate = deferred(); t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = savedJobsApi.preview('https://example.com/job'); const rejected = assert.rejects(pending, /Account changed/);
  storage.setItem('applytrack_token', token('account-b')); storage.setItem('applytrack_user', JSON.stringify({ id: 'account-b' }));
  gate.resolve(response({ status: 'partial', source: 'link', fields: { jobUrl: 'https://example.com/job' }, message: 'Review' })); await rejected;
});

test('archive requests accept an empty DELETE body in Fastify while wishlist creates still parse JSON', async t => {
  browser(t); savedJobsCache.clearAll();
  const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');
  const app = Fastify({ logger: false }); t.after(() => app.close());
  app.delete('/api/v1/saved-jobs/one', async request => {
    assert.equal(request.headers['content-type'], undefined);
    assert.equal(request.body, undefined);
    return { data: { archived: true } };
  });
  app.delete('/api/v1/applications/one', async request => {
    assert.equal(request.headers['content-type'], undefined);
    assert.equal(request.body, undefined);
    return { data: { archived: true } };
  });
  app.post('/api/v1/saved-jobs', async request => {
    assert.equal(request.headers['content-type'], 'application/json');
    assert.equal(request.body.companyName, 'Example');
    assert.equal(request.body.createRequestId, 'request-one');
    return { data: savedJob('one') };
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const result = await app.inject({ method: options.method, url, headers: options.headers, ...(options.body !== undefined && { payload: options.body }) });
    return new Response(result.body, { status: result.statusCode });
  });
  assert.equal((await savedJobsApi.archive('one')).archived, true);
  await applicationsApi.archive('one');
  assert.equal((await savedJobsApi.create({ companyName: 'Example', roleTitle: 'Engineer' }, 'request-one')).id, 'one');
});

test('wishlist refresh coalesces calls and keeps descriptions and notes out of the list snapshot', async t => {
  const storage = browser(t); savedJobsCache.clearAll();
  let calls = 0; const gate = deferred();
  t.mock.method(globalThis, 'fetch', async () => { calls++; return gate.promise; });
  const first = savedJobsApi.list(); const second = savedJobsApi.list();
  assert.equal(first, second);
  gate.resolve(response([savedJob('one', { jobDescription: 'Private description', notes: 'Private notes' })]));
  assert.equal((await first)[0].id, 'one'); assert.equal(calls, 1);
  const snapshot = storage.getItem('applytrack_saved_jobs:v1:account-a');
  assert.ok(snapshot); assert.equal(snapshot.includes('jobDescription'), false); assert.equal(snapshot.includes('notes'), false);
});

test('wishlist cache rejects corrupt, expired, foreign and unsafe snapshots', t => {
  const storage = browser(t); savedJobsCache.clearAll();
  const key = 'applytrack_saved_jobs:v1:account-a';
  for (const value of ['broken', JSON.stringify({ userId: 'account-b', expiresAt: Date.now() + 5000, jobs: [savedJob('one')] }),
    JSON.stringify({ userId: 'account-a', expiresAt: Date.now() - 1, jobs: [] }),
    JSON.stringify({ userId: 'account-a', expiresAt: Date.now() + 5000, jobs: [savedJob('one', { jobUrl: 'javascript:alert(1)' })] })]) {
    storage.setItem(key, value); assert.equal(savedJobsCache.read(), null);
  }
});

test('a late wishlist list cannot restore an archived job, including changes from another tab', async t => {
  browser(t); savedJobsCache.clearAll();
  for (const crossTab of [false, true]) {
    const gate = deferred();
    t.mock.method(globalThis, 'fetch', async (_url, options) => options.method === 'GET' ? gate.promise : response({ archived: true }));
    const old = savedJobsApi.list(); const rejected = assert.rejects(old, /changed/);
    if (crossTab) savedJobsCache.invalidate(false); else await savedJobsApi.archive('one');
    gate.resolve(response([savedJob('one')])); await rejected;
    assert.equal(savedJobsCache.read(), null);
  }
});

test('wishlist responses and mutations cannot display or invalidate a different account', async t => {
  const storage = browser(t); savedJobsCache.clearAll();
  const gate = deferred(); t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = savedJobsApi.create({ companyName: 'Private A', roleTitle: 'Engineer' }, 'request-one');
  const rejected = assert.rejects(pending, /Account changed/);
  storage.setItem('applytrack_token', token('account-b')); storage.setItem('applytrack_user', JSON.stringify({ id: 'account-b' }));
  const current = savedJobsCache.capture(); savedJobsCache.write(current, [savedJob('b')]);
  gate.resolve(response(savedJob('a'))); await rejected;
  assert.equal(savedJobsCache.current(current), true); assert.equal(savedJobsCache.read()[0].id, 'b');
});

test('wishlist failed archives preserve snapshots and auth errors never become cached success', async t => {
  browser(t); savedJobsCache.clearAll(); savedJobsCache.write(savedJobsCache.capture(), [savedJob('one')]);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ error: 'Unavailable' }), { status: 503 }));
  await assert.rejects(savedJobsApi.archive('one')); assert.equal(savedJobsCache.read()[0].id, 'one');
  for (const status of [401, 403]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ error: 'Sign in' }), { status }));
    await assert.rejects(savedJobsApi.list(), error => error.status === status);
  }
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Offline'); });
  assert.equal((await savedJobsApi.list())[0].id, 'one');
});

test('wishlist create forwards a stable request ID and apply invalidates the application snapshot', async t => {
  browser(t); savedJobsCache.clearAll();
  let body; t.mock.method(globalThis, 'fetch', async (_url, options) => { body = JSON.parse(options.body); return response(savedJob('one')); });
  await savedJobsApi.create({ companyName: 'Example', roleTitle: 'Engineer' }, 'same-request');
  assert.equal(body.createRequestId, 'same-request');
  const session = applicationsCache.getSession(); applicationsCache.write(session, list(application('old')));
  t.mock.method(globalThis, 'fetch', async () => response({ applicationId: 'new', alreadyApplied: false }));
  await savedJobsApi.apply('one', '2026-11-29'); assert.equal(applicationsCache.isCurrent(session), false);
});

test('logout and confirmed account deletion purge wishlist snapshots and fence late responses', async t => {
  const storage = browser(t); savedJobsCache.clearAll(); savedJobsCache.write(savedJobsCache.capture(), [savedJob('one')]);
  storage.setItem('applytrack_saved_jobs:v1:account-b', 'other account snapshot');
  const old = savedJobsCache.capture();
  t.mock.method(globalThis, 'fetch', async () => response({})); await authApi.logout();
  assert.equal(storage.getItem('applytrack_saved_jobs:v1:account-a'), null); assert.equal(storage.getItem('applytrack_saved_jobs:v1:account-b'), null);
  savedJobsCache.write(old, [savedJob('late')]); assert.equal(savedJobsCache.read(), null);
  storage.setItem('applytrack_token', token('account-a')); storage.setItem('applytrack_user', JSON.stringify({ id: 'account-a' }));
  savedJobsCache.write(savedJobsCache.capture(), [savedJob('one')]);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ code: 'ACCOUNT_DELETED' }), { status: 401 }));
  await authApi.getMe(); assert.equal(storage.getItem('applytrack_saved_jobs:v1:account-a'), null);
});

test('saved job CSV neutralizes spreadsheet formulas and retains quoted multiline descriptions', async () => {
  const { savedJobCsvCell } = await import(moduleUrl('../src/utils/csvExport.utils.ts'));
  for (const value of ['=1+1', '+SUM(A1)', '-2', '@SUM(A1)', '  =1', '\ttext', '\ntext']) assert.ok(savedJobCsvCell(value).startsWith('"\''));
  assert.equal(savedJobCsvCell('A "quoted"\nrole'), '"A ""quoted""\nrole"'); assert.equal(savedJobCsvCell(null), '""');
});

test('shared opportunity choice survives sign-in once and expires without keeping account records', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'); const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  t.after(() => descriptor ? Object.defineProperty(globalThis, 'sessionStorage', descriptor) : Reflect.deleteProperty(globalThis, 'sessionStorage'));
  const { shareCapture } = await import(moduleUrl('../src/features/saved-jobs/shareCapture.ts'));
  shareCapture.keep('saved', { companyName: 'Example', roleTitle: 'Engineer', jobUrl: 'https://example.test/job' });
  assert.equal(shareCapture.read().kind, 'saved'); shareCapture.clear(); assert.equal(shareCapture.read(), null);
  storage.setItem('applytrack_pending_opportunity', JSON.stringify({ kind: 'saved', fields: {}, expiresAt: Date.now() - 1 }));
  assert.equal(shareCapture.read(), null);
});

test('automatic sync coalesces requests and cooldown responses leave the cached list revision intact', async t => {
  browser(t);
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('a')));
  let calls = 0;
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    assert.ok(String(url).endsWith('/sync-gmail/auto'));
    return gate.promise;
  });
  const first = applicationsApi.syncGmail('auto');
  const second = applicationsApi.syncGmail('auto');
  assert.equal(first, second);
  gate.resolve(response({ skipped: true, reason: 'cooldown', syncedCount: 0, message: 'Recently synced', completedAt: null }));
  assert.equal((await first).skipped, true);
  assert.equal(calls, 1);
  assert.equal(applicationsCache.isCurrent(session), true);
});

test('manual sync already in progress is informational and preserves the current application cache', async t => {
  browser(t);
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('a')));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    assert.ok(String(url).endsWith('/sync-gmail'));
    return response({ skipped: true, reason: 'busy', syncedCount: 0, message: 'Gmail sync is already running.', completedAt: null });
  });
  const result = await applicationsApi.syncGmail('manual');
  assert.equal(result.reason, 'busy');
  assert.equal(result.skipped, true);
  assert.equal(calls, 1);
  assert.equal(applicationsCache.isCurrent(session), true);
  assert.equal(applicationsCache.read().applications[0].id, 'a');
});

test('a deleted-account response clears its saved AI vault and sync hints while retaining other accounts vaults', async t => {
  const storage = browser(t);
  storage.setItem('applytrack_ai_vault:v1:account-a', 'encrypted-fixture');
  storage.setItem('applytrack_ai_vault:v1:account-b', 'other-encrypted-fixture');
  storage.setItem('applytrack_gmail_auto_after_account-a', '123');
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ code: 'ACCOUNT_DELETED' }), { status: 401 }));
  assert.equal(await authApi.getMe(), null);
  assert.equal(storage.getItem('applytrack_ai_vault:v1:account-a'), null);
  assert.equal(storage.getItem('applytrack_gmail_auto_after_account-a'), null);
  assert.equal(storage.getItem('applytrack_ai_vault:v1:account-b'), 'other-encrypted-fixture');
  assert.equal(storage.getItem('applytrack_token'), null);
});

test('an account switch while parsing a deletion response cannot clear the new account', async t => {
  const storage = browser(t);
  const body = deferred();
  t.mock.method(globalThis, 'fetch', async () => ({ status: 401, json: () => body.promise }));
  const pending = authApi.getMe();
  await Promise.resolve(); await Promise.resolve();
  const nextToken = token('account-b'); storage.setItem('applytrack_token', nextToken);
  body.resolve({ code: 'ACCOUNT_DELETED' });
  await pending;
  assert.equal(storage.getItem('applytrack_token'), nextToken);
});

test('finishing deletion from an old session never signs out a newly selected account', async t => {
  const storage = browser(t);
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = accountDeletionApi.deleteAccount('account-a', 'account-a@example.test', 'DELETE');
  const nextToken = token('account-b'); storage.setItem('applytrack_token', nextToken);
  gate.resolve(response({ deleted: true, providerCleanupIncomplete: false }));
  await assert.rejects(pending, /previous account was deleted/);
  assert.equal(storage.getItem('applytrack_token'), nextToken);
});

test('a sync response from the old account cannot invalidate the new account cache', async t => {
  const storage = browser(t);
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = applicationsApi.syncGmail();
  storage.setItem('applytrack_token', token('account-b'));
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('b')));
  gate.resolve(response({ skipped: false, syncedCount: 1, message: 'Synced', completedAt: '2026-11-27T00:00:00Z' }));
  await assert.rejects(pending, /Account changed/);
  assert.equal(applicationsCache.isCurrent(session), true);
});

test('cache separates two accounts and never reads the legacy shared snapshot', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_applications', JSON.stringify([application('legacy')]));
  storage.setItem('applytrack_token', token('account-a'));
  cache.write(cache.getSession(), list(application('a')));
  storage.setItem('applytrack_token', token('account-b'));
  assert.equal(cache.read(), null);
  cache.write(cache.getSession(), list(application('b')));
  assert.equal(cache.read().applications[0].id, 'b');
  storage.setItem('applytrack_token', token('account-a'));
  assert.equal(cache.read().applications[0].id, 'a');
  cache.clear();
  assert.deepEqual([...storage.values.keys()], ['applytrack_token']);
});

test('corrupt, malformed, wrongly owned, and expired cached data is ignored', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_token', token('account-a'));
  const session = cache.getSession();
  cache.write(session, list(application('a')));
  const key = [...storage.values.keys()].find(key => key.startsWith('applytrack_applications:'));
  for (const value of ['{', 'null', JSON.stringify({ version: 1, userId: 'account-b', data: list(application('b')) }),
    JSON.stringify({ version: 1, userId: 'account-a', data: list({ id: 'incomplete' }) })]) {
    storage.setItem(key, value);
    assert.equal(cache.read(), null);
  }
  assert.equal(getCacheUserId(token('account-a', 1)), null);
  assert.equal(getCacheUserId('broken-token'), null);
});

test('an old list cannot overwrite a successful edit or restore a logged-out snapshot', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_token', token('account-a'));
  const original = cache.getSession();
  cache.write(original, list(application('a')));
  cache.upsert(original, application('a', { status: 'INTERVIEW' }));
  assert.equal(cache.write(original, list(application('a'))), false);
  assert.equal(cache.read().applications[0].status, 'INTERVIEW');
  const beforeLogout = cache.getSession();
  cache.clear();
  assert.equal(cache.write(beforeLogout, list(application('a'))), false);
  assert.equal(cache.read(), null);
});

test('unavailable browser storage degrades to no cache', () => {
  const cache = createApplicationsCache(() => { throw new Error('Storage blocked'); });
  assert.equal(cache.getSession(), null);
  assert.equal(cache.read(), null);
  assert.equal(cache.write(null, list(application('a'))), false);
  assert.doesNotThrow(() => cache.clear());
});

test('list fetches fresh server data, coalesces concurrent requests, and saves a reload snapshot', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('old')));
  const network = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => network.promise);
  const first = applicationsApi.list();
  const second = applicationsApi.list();
  assert.equal(first, second);
  network.resolve(response(list(application('fresh'))));
  assert.equal((await first).applications[0].id, 'fresh');
  assert.equal(fetch.mock.callCount(), 1);
  const reloaded = createApplicationsCache(() => storage);
  assert.equal(reloaded.read().applications[0].id, 'fresh');
});

test('offline fallback applies filters and never falls back across accounts', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(
    application('a', { status: 'INTERVIEW', notes: 'typescript' }), application('b')
  ));
  assert.equal((await applicationsApi.list({ status: 'INTERVIEW', search: 'TypeScript' })).totalCount, 1);
  storage.setItem('applytrack_token', token('account-b'));
  await assert.rejects(applicationsApi.list(), /Unexpected fetch/);
});

test('401 and 403 responses are not replaced with a cached success', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  for (const status of [401, 403]) {
    t.mock.method(globalThis, 'fetch', async () => response(null, status));
    await assert.rejects(applicationsApi.list(), /Unable to load applications/);
  }
});

test('switching accounts during a request cannot display or cache its old response', async t => {
  const storage = browser(t);
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const request = applicationsApi.list();
  storage.setItem('applytrack_token', token('account-b'));
  network.resolve(response(list(application('private-a'))));
  await assert.rejects(request, /Account changed/);
  assert.equal(applicationsCache.read(), null);
});

test('successful creates and edits persist; failed edits and archives leave the snapshot intact', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  t.mock.method(globalThis, 'fetch', async () => response(application('b')));
  await applicationsApi.create({ companyName: 'Company b', roleTitle: 'Developer' });
  assert.equal(applicationsCache.read().totalCount, 2);
  t.mock.method(globalThis, 'fetch', async () => response(application('a', { status: 'OFFER' })));
  await applicationsApi.updateStatus('a', 'OFFER');
  assert.equal(applicationsCache.read().applications.find(item => item.id === 'a').status, 'OFFER');
  t.mock.method(globalThis, 'fetch', async () => response(null, 500));
  await assert.rejects(applicationsApi.update('a', { notes: 'Failed change' }));
  await assert.rejects(applicationsApi.archive('b'));
  assert.equal(applicationsCache.read().totalCount, 2);
  assert.equal(applicationsCache.read().applications.find(item => item.id === 'a').notes, undefined);
  t.mock.method(globalThis, 'fetch', async () => response({ archived: true }));
  await applicationsApi.archive('b');
  assert.equal(applicationsCache.read().totalCount, 1);
});

test('an older network list cannot undo an edit that completed while it was loading', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const oldRequest = applicationsApi.list();
  t.mock.method(globalThis, 'fetch', async () => response(application('a', { status: 'OFFER' })));
  await applicationsApi.updateStatus('a', 'OFFER');
  network.resolve(response(list(application('a'))));
  await assert.rejects(oldRequest, /Applications changed/);
  assert.equal(applicationsCache.read().applications[0].status, 'OFFER');
});

test('sync invalidates pending lists and the subsequent refresh persists new Gmail applications', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('old')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const oldRequest = applicationsApi.list();
  t.mock.method(globalThis, 'fetch', async () => response({ syncedCount: 1, message: 'Synced', completedAt: '2026-11-26' }));
  await applicationsApi.syncGmail();
  t.mock.method(globalThis, 'fetch', async () => response(list(application('old'), application('gmail'))));
  await applicationsApi.list();
  network.resolve(response(list(application('old'))));
  await assert.rejects(oldRequest, /Applications changed/);
  assert.equal(applicationsCache.read().totalCount, 2);
});

test('quota errors do not discard fresh applications or a successful user response', async t => {
  const storage = browser(t);
  storage.setItem = () => { throw new Error('Quota exceeded'); };
  t.mock.method(globalThis, 'fetch', async () => response(list(application('fresh'))));
  assert.equal((await applicationsApi.list()).applications[0].id, 'fresh');
  t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test' }));
  assert.equal((await authApi.getMe()).id, 'account-a');
});

test('logout clears every account cache immediately and late responses cannot repopulate it', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  storage.setItem('applytrack_token', token('account-b'));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  const pendingUser = deferred();
  t.mock.method(globalThis, 'fetch', () => pendingUser.promise);
  const profile = authApi.getMe();
  const logoutResponse = deferred();
  t.mock.method(globalThis, 'fetch', () => logoutResponse.promise);
  const logout = authApi.logout();
  assert.equal(storage.getItem('applytrack_token'), null);
  assert.equal(storage.getItem('applytrack_user'), null);
  assert.ok([...storage.values.keys()].every(key => !key.startsWith('applytrack_applications')));
  pendingUser.resolve(response({ id: 'account-b', email: 'b@example.test' }));
  assert.equal(await profile, null);
  assert.equal(getCachedSessionUser(), null);
  assert.equal(storage.getItem('applytrack_user'), null);
  logoutResponse.resolve(response({ loggedOut: true }));
  await logout;
});

test('batch archive updates the snapshot only after a successful response', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a'), application('b'), application('c')));
  t.mock.method(globalThis, 'fetch', async () => response(null, 500));
  await assert.rejects(applicationsApi.batchArchive(['a', 'b']));
  assert.equal(applicationsCache.read().totalCount, 3);
  t.mock.method(globalThis, 'fetch', async () => response({ count: 2 }));
  await applicationsApi.batchArchive(['a', 'b']);
  assert.deepEqual(applicationsCache.read(), list(application('c')));
});

test('an edit response from the previous account cannot alter the current account cache', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const editing = applicationsApi.update('a', { notes: 'Private A' });
  storage.setItem('applytrack_token', token('account-b'));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  network.resolve(response(application('a', { notes: 'Private A' })));
  await assert.rejects(editing, /Account changed/);
  assert.deepEqual(applicationsCache.read(), list(application('b')));
});

test('conflicts reload the current card without retrying a stale or unversioned mutation', async t => {
  browser(t);
  const latest = application('a', { status: 'OFFER', version: 4 });
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return options.method === 'PATCH'
      ? new Response(JSON.stringify({ code: 'APPLICATION_CONFLICT', error: 'Changed' }), { status: 409 })
      : response(latest);
  });
  await assert.rejects(applicationsApi.update('a', { notes: 'Unsaved' }), error => {
    assert.ok(error instanceof ApplicationConflictError);
    assert.deepEqual(error.currentApplication, latest);
    return true;
  });
  assert.equal(requests.length, 2);
  assert.equal(requests.filter(request => request.options.method === 'PATCH').length, 1);
  assert.deepEqual(applicationsCache.read(), list(latest));
});

test('versioned stage changes send the displayed revision and cache the returned revision', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a', { version: 3 })));
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { status: 'INTERVIEW', expectedVersion: 3 });
    return response(application('a', { status: 'INTERVIEW', version: 4 }));
  });
  assert.equal((await applicationsApi.updateStatus('a', 'INTERVIEW', 3)).version, 4);
  assert.equal(applicationsCache.read().applications[0].version, 4);
});

test('a late mutation cannot replace a newer revision or restore an archived cached card', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a', { version: 3 })));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const saving = applicationsApi.updateStatus('a', 'INTERVIEW', 3);
  const newer = application('a', { status: 'OFFER', version: 5 });
  applicationsCache.upsert(applicationsCache.getSession(), newer);
  network.resolve(response(application('a', { status: 'INTERVIEW', version: 4 })));
  assert.deepEqual(await saving, newer);
  assert.deepEqual(applicationsCache.read(), list(newer));
  const session = applicationsCache.getSession();
  applicationsCache.remove(session, ['a']);
  applicationsCache.upsert(session, newer);
  assert.deepEqual(applicationsCache.read(), list());
});

test('switching accounts during conflict reload does not expose or cache the previous card', async t => {
  const storage = browser(t);
  const latestRequest = deferred();
  let notifyRead;
  const reading = new Promise(resolve => { notifyRead = resolve; });
  t.mock.method(globalThis, 'fetch', (_url, options) => {
    if (options.method === 'PATCH') return Promise.resolve(new Response(JSON.stringify({ code: 'APPLICATION_CONFLICT' }), { status: 409 }));
    notifyRead();
    return latestRequest.promise;
  });
  const saving = applicationsApi.update('a', { notes: 'A', expectedVersion: 1 });
  await reading;
  storage.setItem('applytrack_token', token('account-b'));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  latestRequest.resolve(response(application('a', { version: 2 })));
  await assert.rejects(saving, /Account changed/);
  assert.deepEqual(applicationsCache.read(), list(application('b')));
});

test('a delayed 401 from a previous account cannot clear a new account session', async t => {
  const storage = browser(t);
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const profile = authApi.getMe();
  const currentToken = token('account-b');
  storage.setItem('applytrack_token', currentToken);
  storage.setItem('applytrack_user', JSON.stringify({ id: 'account-b', email: 'b@example.test' }));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  network.resolve(response(null, 401));
  assert.equal(await profile, null);
  assert.equal(storage.getItem('applytrack_token'), currentToken);
  assert.equal(getCachedSessionUser().id, 'account-b');
  assert.equal(applicationsCache.read().applications[0].id, 'b');
});

test('simultaneous profile refreshes share one request and later refreshes stay fresh', async t => {
  browser(t);
  const network = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => network.promise);
  const first = authApi.getMe();
  const second = authApi.getMe();
  assert.equal(first, second);
  assert.equal(fetch.mock.callCount(), 1);
  network.resolve(response({ id: 'account-a', email: 'a@example.test', fullName: 'First' }));
  assert.equal((await first).fullName, 'First');
  assert.equal((await second).fullName, 'First');
  const next = t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test', fullName: 'Updated' }));
  assert.equal((await authApi.getMe()).fullName, 'Updated');
  assert.equal(next.mock.callCount(), 1);
});

test('a failed profile refresh releases the shared request for the next attempt', async t => {
  browser(t);
  // An unavailable backend keeps the current cached identity.
  assert.equal((await authApi.getMe()).id, 'account-a');
  const fetch = t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test', fullName: 'Recovered' }));
  assert.equal((await authApi.getMe()).fullName, 'Recovered');
  assert.equal(fetch.mock.callCount(), 1);
});

test('an old account request finishing does not clear a new account pending refresh', async t => {
  const storage = browser(t);
  const oldNetwork = deferred();
  t.mock.method(globalThis, 'fetch', () => oldNetwork.promise);
  const oldProfile = authApi.getMe();
  storage.setItem('applytrack_token', token('account-b'));
  const newNetwork = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => newNetwork.promise);
  const newProfile = authApi.getMe();
  oldNetwork.resolve(response(null, 401));
  assert.equal(await oldProfile, null);
  assert.equal(authApi.getMe(), newProfile);
  assert.equal(fetch.mock.callCount(), 1);
  newNetwork.resolve(response({ id: 'account-b', email: 'b@example.test' }));
  assert.equal((await newProfile).id, 'account-b');
});
