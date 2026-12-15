import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const domainUrl = moduleUrl('../src/features/applications/utils/companyDomain.ts');
const { jobDomainSuggestion, normalizeCompanyDomain } = await import(domainUrl);
const datesUrl = moduleUrl('../src/features/applications/utils/applicationDates.ts');
const hooksUrl = dataModule(`import React from '${import.meta.resolve('react')}'; export default React;
  let values = [], dependencies = [], pending = [], index = 0, dirty = false;
  export const reset = () => { values = []; dependencies = []; pending = []; index = 0; dirty = false; };
  export const begin = () => { index = 0; dirty = false; };
  export const useState = initial => {
    const key = index++;
    if (!(key in values)) values[key] = typeof initial === 'function' ? initial() : initial;
    return [values[key], value => { const next = typeof value === 'function' ? value(values[key]) : value; if (!Object.is(next, values[key])) dirty = true; values[key] = next; }];
  };
  export const useEffect = (effect, next) => {
    const key = index++;
    if (!dependencies[key] || next.some((value, position) => !Object.is(value, dependencies[key][position]))) {
      dependencies[key] = next; pending.push(effect);
    }
  };
  export const flush = () => { const effects = pending; pending = []; for (const effect of effects) effect(); return dirty; };`);
const hooks = await import(hooksUrl);
const apiUrl = dataModule('export const writes = []; export const applicationsApi = { create: async value => { writes.push(value); return value; } };');
const api = await import(apiUrl);
const { AddApplicationModal } = await import(moduleUrl('../src/features/applications/components/AddApplicationModal.tsx', [
  ["from 'react'", `from '${hooksUrl}'`],
  ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`],
  ["from '../api/applicationsApi.js'", `from '${apiUrl}'`],
  ["from '../utils/companyDomain.js'", `from '${domainUrl}'`],
  ["from '../utils/applicationDates.js'", `from '${datesUrl}'`],
  ["from '../../../components/ui/CompanyLogo.js'", `from '${dataModule('export const CompanyLogo = () => null;')}'`],
  ["from '../../../hooks/useDialogFocus.js'", `from '${dataModule('export const useDialogFocus = () => null;')}'`]
]));
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  return node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
}
function fixture(initialData) {
  hooks.reset(); api.writes.length = 0;
  const props = { isOpen: true, onClose() {}, onSuccess() {}, initialData };
  const render = () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      hooks.begin(); const result = AddApplicationModal(props);
      if (!hooks.flush()) return nodes(result);
    }
    throw new Error('Form effects did not settle');
  };
  const change = (id, value) => { render().find(node => node.props?.id === id).props.onChange({ target: { value } }); };
  const click = label => { render().find(node => node.type === 'button' && text(node) === label).props.onClick(); };
  const submit = () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  return { props, render, change, click, submit, domain: () => render().find(node => node.props?.id === 'application-domain').props.value };
}

test('user-provided domains preserve real suffixes, subdomains and alternative brand names without generating a .com', () => {
  assert.equal(normalizeCompanyDomain('EXAMPLE.in'), 'example.in');
  assert.equal(normalizeCompanyDomain('@different-brand.io'), 'different-brand.io');
  assert.equal(normalizeCompanyDomain('https://www.example.co.in/careers'), 'example.co.in');
  assert.equal(jobDomainSuggestion('https://careers.example.co.in/roles/123').domain, 'careers.example.co.in');
  assert.equal(jobDomainSuggestion('https://jobs.different-brand.io/roles/123').domain, 'jobs.different-brand.io');
  assert.equal(normalizeCompanyDomain('Example Company'), null);
});

test('recruiting, social and shortened links never suggest their host as the employer domain', () => {
  for (const url of ['https://nvidia.wd5.myworkdayjobs.com/jobs/123', 'https://boards.greenhouse.io/employer/jobs/1',
    'https://jobs.lever.co/employer/123', 'https://employer.ashbyhq.com/123', 'https://linkedin.com/jobs/view/1',
    'https://www.indeed.co.in/job/1', 'https://x.com/jobs/status/123', 'https://bit.ly/example']) assert.equal(jobDomainSuggestion(url).domain, null, url);
  assert.equal(jobDomainSuggestion('https://linkedin.com/jobs/view/1').detectedSource, 'LinkedIn');
  assert.equal(jobDomainSuggestion('https://linkedin.com.example.test/jobs').detectedSource, 'Careers Page');
  assert.equal(jobDomainSuggestion('https://notlinkedin.com/jobs').domain, 'notlinkedin.com');
});

test('malformed hosts, credentials, addresses and non-web protocols are not accepted as employer domains', () => {
  for (const value of ['localhost', 'person@example.in', 'https://person:fixture@example.in', 'javascript:alert(1)',
    'file:///company.in', 'http://127.0.0.1', 'bad..example.in', '-bad.example.in', 'example.in\n.evil.test']) assert.equal(normalizeCompanyDomain(value), null, value);
});

test('typing only a company name saves without inventing a domain', async () => {
  const form = fixture();
  form.change('application-company', 'A Different Brand'); form.change('application-role', 'Engineer');
  assert.equal(form.domain(), '');
  await form.submit();
  assert.equal(api.writes[0].companyDomain, undefined);
  assert.equal(api.writes[0].companyName, 'A Different Brand');
});

test('a website host stays a suggestion until accepted and can be omitted entirely', async () => {
  const data = { companyName: 'Example', roleTitle: 'Engineer', jobUrl: 'https://careers.example.co.in/jobs/123' };
  let form = fixture(data);
  assert.equal(form.domain(), ''); assert.match(text(form.render()), /Website host from your link: careers.example.co.in/);
  await form.submit(); assert.equal(api.writes[0].companyDomain, undefined);
  form = fixture(data); form.click('Use this domain');
  assert.equal(form.domain(), 'careers.example.co.in');
  form.change('application-url', 'https://jobs.other.io/123'); form.change('application-company', 'Example India');
  await form.submit(); assert.equal(api.writes[0].companyDomain, 'careers.example.co.in');
});

test('manual domains and deliberate clearing survive later company, URL and import edits', async () => {
  const form = fixture({ companyName: 'Brand', roleTitle: 'Engineer' });
  form.change('application-domain', 'official-brand.in');
  form.change('application-company', 'Brand Incorporated'); form.change('application-url', 'https://jobs.other.io/1');
  form.props.initialData = { companyName: 'Brand', roleTitle: 'Engineer', jobUrl: 'https://another.test/job', companyDomain: 'unconfirmed.test' };
  assert.equal(form.domain(), 'official-brand.in');
  form.change('application-domain', ''); form.change('application-url', 'https://jobs.example.io/2');
  assert.equal(form.domain(), '');
  await form.submit(); assert.equal(api.writes[0].companyDomain, undefined);
});

test('imported domains remain visible but cannot be saved before confirmation', async () => {
  const form = fixture({ companyName: 'Example', roleTitle: 'Engineer', companyDomain: 'EXAMPLE.io' });
  assert.equal(form.domain(), 'EXAMPLE.io');
  await form.submit(); assert.equal(api.writes.length, 0); assert.match(text(form.render()), /Confirm the imported employer domain/);
  form.click('Confirm domain');
  await form.submit(); assert.equal(api.writes[0].companyDomain, 'example.io');
});

test('hosted job imports keep their original URL and save no employer domain', async () => {
  for (const jobUrl of ['https://nvidia.wd5.myworkdayjobs.com/jobs/123', 'https://linkedin.com/jobs/view/123']) {
    const form = fixture({ companyName: 'NVIDIA', roleTitle: 'Intern', jobUrl });
    assert.equal(form.domain(), ''); assert.doesNotMatch(text(form.render()), /Website host from your link/);
    await form.submit(); assert.equal(api.writes[0].companyDomain, undefined); assert.equal(api.writes[0].jobUrl, jobUrl);
  }
});

test('invalid domains keep the draft open and a corrected manual value can be saved', async () => {
  const form = fixture({ companyName: 'Example', roleTitle: 'Engineer' });
  form.change('application-domain', 'not-a-domain');
  await form.submit(); assert.equal(api.writes.length, 0); assert.match(text(form.render()), /valid employer domain/);
  assert.equal(form.domain(), 'not-a-domain');
  form.change('application-domain', 'https://www.example.in/careers');
  await form.submit(); assert.equal(api.writes[0].companyDomain, 'example.in');
});

test('replacing an unconfirmed import clears its candidate and closing resets domain confirmation', async () => {
  const form = fixture({ companyName: 'Example', roleTitle: 'Engineer', companyDomain: 'old.test' });
  assert.equal(form.domain(), 'old.test');
  form.props.initialData = { companyName: 'Example', roleTitle: 'Engineer', jobUrl: 'https://new.example.in/jobs/1' };
  assert.equal(form.domain(), '');
  form.click('Use this domain'); assert.equal(form.domain(), 'new.example.in');
  form.props.isOpen = false; form.render();
  form.props.isOpen = true; form.props.initialData = { companyName: 'Another', roleTitle: 'Engineer' };
  assert.equal(form.domain(), '');
  await form.submit(); assert.equal(api.writes[0].companyDomain, undefined);
});

test('manual creation defaults Applied on to today and preserves a chosen older date during company edits', async () => {
  const form = fixture({ companyName: 'Example', roleTitle: 'Engineer' });
  const today = new Date();
  const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  assert.equal(form.render().find(node => node.props?.id === 'application-applied-on').props.value, day);
  form.change('application-applied-on', '2020-11-15');
  form.change('application-domain', 'example.in'); form.change('application-company', 'Example India');
  await form.submit();
  const stored = new Date(api.writes[0].appliedDate);
  assert.equal(stored.getFullYear(), 2020); assert.equal(stored.getMonth(), 10); assert.equal(stored.getDate(), 15);
  assert.equal(api.writes[0].companyDomain, 'example.in');
  form.props.isOpen = false; form.render(); form.props.isOpen = true;
  assert.equal(form.render().find(node => node.props?.id === 'application-applied-on').props.value, day);
});

test('future applied dates leave the form and confirmed domain intact', async () => {
  const form = fixture({ companyName: 'Example', roleTitle: 'Engineer' });
  form.change('application-domain', 'example.io'); form.change('application-applied-on', '2099-12-31');
  await form.submit();
  assert.equal(api.writes.length, 0); assert.match(text(form.render()), /Applied on cannot be in the future/);
  assert.equal(form.domain(), 'example.io');
});
