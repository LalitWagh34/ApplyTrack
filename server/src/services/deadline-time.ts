export function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); return true; }
  catch { return false; }
}

/** Saved Jobs stores a calendar date at UTC midnight. Interpret its date at 9 AM locally. */
export function savedJobReminderTime(deadline: Date, timeZone: string): Date | null {
  if (!validTimeZone(timeZone) || !Number.isFinite(deadline.getTime())) return null;
  const day = deadline.toISOString().slice(0, 10);
  const target = Date.parse(day + 'T09:00:00Z');
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = Object.fromEntries(format.formatToParts(guess).map(part => [part.type, part.value]));
    const local = Date.parse(parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute + ':' + parts.second + 'Z');
    const delta = target - local;
    if (!delta) return new Date(guess);
    guess += delta;
  }
  return null;
}

export function deadlineAlertWindows(deadline: Date, now: Date, includeDue: boolean, warningAt = new Date(deadline.getTime() - 86_400_000)): Array<'before' | 'due'> {
  const remaining = deadline.getTime() - now.getTime();
  if (remaining > 0 && now >= warningAt) return ['before'];
  if (includeDue && remaining <= 0 && remaining > -86_400_000) return ['due'];
  return [];
}
