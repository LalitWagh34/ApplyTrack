const pad = (value: number) => String(value).padStart(2, '0');

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local timezone';
}

export function localDateFields(value?: string | null): { date: string; time: string } {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return { date: '', time: '' };
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`
  };
}

function validCalendarDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z'))
    || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    throw new Error('Choose a valid calendar date.');
  }
}

export function appointmentOptions(date: string, time: string): string[] {
  validCalendarDate(date);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Choose an interview time.');
  const wallTime = Date.parse(`${date}T${time}:00Z`);
  const local = new Date(`${date}T${time}:00`);
  const offsets = new Set<number>();
  // Sample both sides of a clock change, including half-hour transitions.
  for (let hours = -36; hours <= 36; hours += 12) offsets.add(new Date(local.getTime() + hours * 3600000).getTimezoneOffset());
  const options = [...offsets].map(offset => new Date(wallTime + offset * 60000).toISOString())
    .filter(instant => {
      const fields = localDateFields(instant);
      return fields.date === date && fields.time === time;
    }).sort();
  if (!options.length) throw new Error('This time does not exist because the clocks change. Choose another interview time.');
  return options;
}

export function offsetLabel(instant: string): string {
  const offset = -new Date(instant).getTimezoneOffset();
  return `UTC${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

export function serializeStageDate(date: string, time: string, interview: boolean, selectedInstant = ''): string | null {
  if (!date) return null;
  validCalendarDate(date);
  if (interview) {
    const options = appointmentOptions(date, time);
    if (options.length === 1) return options[0];
    if (options.includes(selectedInstant)) return selectedInstant;
    throw new Error('This time occurs twice because the clocks change. Choose its UTC offset.');
  }
  const endOfDay = new Date(`${date}T23:59:59.999`);
  if (localDateFields(endOfDay.toISOString()).date !== date) throw new Error('This calendar date does not exist in your timezone. Choose another date.');
  return endOfDay.toISOString();
}

export function serializeAppliedDate(date: string, now = new Date()): string {
  if (!date) throw new Error('Choose when you applied.');
  validCalendarDate(date);
  if (date > localDateFields(now.toISOString()).date) throw new Error('Applied on cannot be in the future.');
  const startOfDay = new Date(date + 'T00:00:00');
  if (localDateFields(startOfDay.toISOString()).date !== date) throw new Error('This applied date does not exist in your timezone. Choose another date.');
  return startOfDay.toISOString();
}
