import React from 'react';
import { appointmentOptions, browserTimeZone, offsetLabel } from '../utils/applicationDates.js';

interface StageDateFieldsProps {
  date: string;
  time: string;
  selectedInstant: string;
  interview: boolean;
  disabled: boolean;
  onChange: (fields: { date: string; time: string; selectedInstant: string }) => void;
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-color)',
  backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)', fontSize: '0.82rem'
};
const labelStyle: React.CSSProperties = { display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' };

export function StageDateFields({ date, time, selectedInstant, interview, disabled, onChange }: StageDateFieldsProps) {
  let options: string[] = [];
  let error = '';
  if (interview && date && time) {
    try { options = appointmentOptions(date, time); }
    catch (failure: unknown) { error = failure instanceof Error ? failure.message : 'Choose a valid interview time.'; }
  }
  const selectedOption = options.find(instant => Math.floor(Date.parse(instant) / 60000) === Math.floor(Date.parse(selectedInstant) / 60000)) || '';
  return <div>
    <label htmlFor="application-stage-date" style={labelStyle}>{interview ? 'Interview date' : 'Deadline date'}</label>
    <input id="application-stage-date" type="date" value={date} disabled={disabled} style={inputStyle}
      onChange={event => onChange({ date: event.target.value, time, selectedInstant: '' })} />
    {interview && <>
      <label htmlFor="application-stage-time" style={{ ...labelStyle, marginTop: '10px' }}>Interview time</label>
      <input id="application-stage-time" type="time" value={time} disabled={disabled || !date} style={inputStyle}
        onChange={event => onChange({ date, time: event.target.value, selectedInstant: '' })} />
      {options.length > 1 && <>
        <label htmlFor="application-stage-offset" style={{ ...labelStyle, marginTop: '10px' }}>This time occurs twice. Choose its offset.</label>
        <select id="application-stage-offset" value={selectedOption} disabled={disabled} style={inputStyle}
          onChange={event => onChange({ date, time, selectedInstant: event.target.value })}>
          <option value="">Choose UTC offset</option>
          {options.map(instant => <option key={instant} value={instant}>{offsetLabel(instant)}</option>)}
        </select>
      </>}
    </>}
    <p style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '6px', overflowWrap: 'anywhere' }}>
      {interview ? 'Timezone: ' : 'Due by end of day in '}{browserTimeZone()}
      {interview && options.length === 1 ? ` (${offsetLabel(options[0])})` : ''}
    </p>
    {error && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '6px' }}>{error}</p>}
  </div>;
}
