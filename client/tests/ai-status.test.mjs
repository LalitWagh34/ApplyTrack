import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const imports = [["from 'react'", `from '${import.meta.resolve('react')}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const statusUrl = moduleUrl('../src/features/ai/AiStatusCards.tsx', imports);
const { AiAllowanceCard, AiKeyStatus, parseAiUsage } = await import(statusUrl);

test('allowance display accepts only nonnegative integer usage and configured limits', () => {
  assert.deepEqual(parseAiUsage({ used: 2, limit: 7 }), { used: 2, limit: 7 });
  assert.deepEqual(parseAiUsage({ used: 0, limit: 0 }), { used: 0, limit: 0 });
  for (const value of [null, {}, { used: '2', limit: 7 }, { used: -1, limit: 7 }, { used: 1.5, limit: 7 }, { used: 1, limit: Infinity }, { used: NaN, limit: 7 }]) assert.equal(parseAiUsage(value), null);
});

test('exhausted allowances never show negative remaining requests or overflow the meter', () => {
  const html = renderToStaticMarkup(AiAllowanceCard({ usage: { used: 9, limit: 4 }, loading: false }));
  assert.match(html, /<strong>0<\/strong>/);
  assert.match(html, /aria-valuenow="100"/);
  assert.match(html, /width:100%/);
  assert.match(html, /Choose your own key or templates/);
  const disabled = renderToStaticMarkup(AiAllowanceCard({ usage: { used: 0, limit: 0 }, loading: false }));
  assert.match(disabled, /Shared AI is disabled/);
  assert.match(disabled, /aria-valuenow="0"/);
});

test('unavailable and loading usage are distinct from an exhausted allowance', () => {
  const unavailable = renderToStaticMarkup(AiAllowanceCard({ usage: null, loading: false }));
  assert.match(unavailable, /Allowance unavailable/);
  assert.doesNotMatch(unavailable, /role="progressbar"/);
  assert.doesNotMatch(unavailable, /Allowance used/);
  assert.match(renderToStaticMarkup(AiAllowanceCard({ usage: null, loading: true })), /Loading your allowance/);
});

test('key indicators show actual active providers and distinguish locked vaults from absent keys', () => {
  for (const [provider, label] of [['groq', 'Groq'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['gemini', 'Google Gemini'], ['compatible', 'Compatible API']]) {
    const active = renderToStaticMarkup(AiKeyStatus({ mode: 'byok', provider, saved: false }));
    assert.ok(active.includes(label)); assert.match(active, /Key active/); assert.match(active, /No device vault saved/);
  }
  const locked = renderToStaticMarkup(AiKeyStatus({ mode: 'template', saved: true }));
  assert.match(locked, /Templates only/); assert.match(locked, /Vault locked/); assert.doesNotMatch(locked, /Key active/);
  const shared = renderToStaticMarkup(AiKeyStatus({ mode: 'free', saved: false }));
  assert.match(shared, /ApplyTrack/); assert.match(shared, /No saved key/); assert.doesNotMatch(shared, /Key active/);
});

test('currently applied provider status is independent of the editable generation mode', async () => {
  const settings = dataModule(`export const aiSettings = { get: () => ({ mode: 'byok', provider: 'openai', model: 'fixture-model', apiKey: 'fixture-key-must-not-be-displayed' }) };`);
  const { AiSettingsPanel } = await import(moduleUrl('../src/features/ai/AiSettingsPanel.tsx', [
    ...imports, ["from './AiStatusCards.js'", `from '${statusUrl}'`], ["from './aiSettings.js'", `from '${settings}'`],
    ["from './aiRequest.js'", `from '${moduleUrl('../src/features/ai/aiRequest.ts')}'`],
    ["from '../../config/api.config.js'", `from '${dataModule("export const API_BASE_URL = '/api/v1';")}'`]
  ]));
  const { createElement } = await import('react');
  const html = renderToStaticMarkup(createElement(AiSettingsPanel, { userId: 'fixture-owner' }));
  assert.match(html, /CURRENTLY APPLIED/); assert.match(html, /OpenAI/); assert.match(html, /Key active/);
  assert.doesNotMatch(html, /fixture-key-must-not-be-displayed/);
  assert.match(html, /Your selection takes effect when you apply it/);
});
