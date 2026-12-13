import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText;
  return `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`;
}
const datesUrl = moduleUrl('../src/features/applications/utils/applicationDates.ts');
const { appointmentOptions, browserTimeZone, localDateFields, serializeStageDate } = await import(datesUrl);
const { getGoogleCalendarUrl, getOutlookCalendarUrl, generateIcsContent } = await import(moduleUrl('../src/utils/calendar.utils.ts'));
const { StageDateFields } = await import(moduleUrl('../src/features/applications/components/StageDateFields.tsx', [
  ["from 'react'", `from '${import.meta.resolve('react')}'`],
  ["from '../utils/applicationDates.js'", `from '${datesUrl}'`]
]));
function timezone(t, zone) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => { if (previous === undefined) Reflect.deleteProperty(process.env, 'TZ'); else process.env.TZ = previous; });
}
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  return node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
}

test('3 PM IST survives saving, reloading and all calendar exports as the same instant', t => {
  timezone(t, 'Asia/Kolkata');
  const instant = serializeStageDate('2026-12-15', '15:00', true);
  assert.equal(instant, '2026-12-15T09:30:00.000Z');
  assert.deepEqual(localDateFields(instant), { date: '2026-12-15', time: '15:00' });
  assert.deepEqual(localDateFields('2026-12-14T23:30:00.000Z'), { date: '2026-12-15', time: '05:00' });
  const event = { title: 'Interview', startDate: new Date(instant), durationMinutes: 60 };
  assert.equal(new URL(getGoogleCalendarUrl(event)).searchParams.get('dates'), '20261215T093000Z/20261215T103000Z');
  assert.equal(new URL(getOutlookCalendarUrl(event)).searchParams.get('startdt'), instant);
  assert.match(generateIcsContent(event), /DTSTART:20261215T093000Z/);
});

test('date-only deadlines use the selected local day end and invalid dates cannot roll into another month', t => {
  timezone(t, 'Asia/Kolkata');
  const instant = serializeStageDate('2026-12-15', '', false);
  assert.equal(instant, '2026-12-15T18:29:59.999Z');
  assert.equal(localDateFields(instant).date, '2026-12-15');
  assert.equal(serializeStageDate('', '', true), null);
  for (const date of ['2026-02-30', '2026-13-02', 'not-a-date']) assert.throws(() => serializeStageDate(date, '15:00', true), /valid calendar date/);
  assert.throws(() => serializeStageDate('2026-12-15', '', true), /interview time/);
  assert.throws(() => serializeStageDate('2026-12-15', '24:30', true), /interview time/);
});

test('daylight-saving gaps are rejected and repeated times require an explicit UTC offset', t => {
  timezone(t, 'America/New_York');
  assert.throws(() => serializeStageDate('2026-03-08', '02:30', true), /does not exist/);
  const options = appointmentOptions('2026-11-01', '01:30');
  assert.deepEqual(options, ['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z']);
  assert.throws(() => serializeStageDate('2026-11-01', '01:30', true), /Choose its UTC offset/);
  assert.equal(serializeStageDate('2026-11-01', '01:30', true, options[1]), options[1]);
  assert.equal(localDateFields(serializeStageDate('2026-03-08', '', false)).date, '2026-03-08');
});

test('half-hour clock changes and skipped calendar days do not silently shift appointments', t => {
  timezone(t, 'Australia/Lord_Howe');
  const options = appointmentOptions('2026-04-05', '01:45');
  assert.equal(options.length, 2);
  assert.equal(Date.parse(options[1]) - Date.parse(options[0]), 30 * 60000);
  process.env.TZ = 'Pacific/Apia';
  assert.throws(() => serializeStageDate('2011-12-30', '12:00', true), /does not exist/);
  assert.throws(() => serializeStageDate('2011-12-30', '', false), /does not exist/);
});

test('the editor displays its timezone and exposes both offsets when the clock repeats', t => {
  timezone(t, 'America/New_York');
  let change;
  const tree = StageDateFields({ date: '2026-11-01', time: '01:30', selectedInstant: '', interview: true, disabled: false, onChange: fields => { change = fields; } });
  assert.ok(text(tree).includes(browserTimeZone()));
  const select = nodes(tree).find(node => node.type === 'select');
  assert.ok(select);
  assert.match(text(select), /UTC-04:00/);
  assert.match(text(select), /UTC-05:00/);
  const existing = StageDateFields({ date: '2026-11-01', time: '01:30', selectedInstant: '2026-11-01T06:30:12.345Z', interview: true, disabled: false, onChange: () => {} });
  assert.equal(nodes(existing).find(node => node.type === 'select').props.value, '2026-11-01T06:30:00.000Z');
  select.props.onChange({ target: { value: '2026-11-01T06:30:00.000Z' } });
  assert.equal(change.selectedInstant, '2026-11-01T06:30:00.000Z');
  const date = nodes(tree).find(node => node.props?.type === 'date');
  date.props.onChange({ target: { value: '2026-11-02' } });
  assert.equal(change.selectedInstant, '');
});
