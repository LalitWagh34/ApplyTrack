import { ApplicationActionError } from './application-conflict.js';

export function parseApplicationDate(value: string | Date | null | undefined, field = 'deadline'): Date | null | undefined {
  if (value === undefined || value === null) return value;
  const invalid = () => new ApplicationActionError(`Enter a valid ${field} date and time including its timezone.`, 400);
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw invalid();
    return value;
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i.exec(value);
  if (!parts) throw invalid();
  const [, year, month, day, hour, minute, second, , offsetHour, offsetMinute] = parts;
  if (Number(year) < 1 || Number(month) < 1 || Number(month) > 12 || Number(day) < 1
    || Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()
    || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59
    || Number(offsetHour || 0) > 23 || Number(offsetMinute || 0) > 59) throw invalid();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw invalid();
  return date;
}

export function parseAppliedDate(value: string | Date | undefined, now = new Date()): Date | undefined {
  if (value === undefined) return undefined;
  const date = parseApplicationDate(value, 'applied');
  if (!date) throw new ApplicationActionError('Choose when you applied.', 400);
  if (date.getTime() > now.getTime()) throw new ApplicationActionError('Applied on cannot be in the future.', 400);
  return date;
}
