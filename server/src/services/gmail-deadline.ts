/** Parse explicit dates without relying on the server's locale or timezone. */
export function gmailDeadline(text: string, receivedAt: Date): Date | null {
  const relative = text.match(/\b(?:within|next|in)\s+(\d+)\s*(hours?|hrs?|days?)\b/i);
  if (relative) {
    const amount = Number(relative[1]);
    const hours = /^h/i.test(relative[2]);
    if (amount > 0 && amount <= (hours ? 168 : 30)) {
      return new Date(receivedAt.getTime() + amount * (hours ? 3_600_000 : 86_400_000));
    }
  }
  const explicit = text.match(/\b(?:deadline|due\s+date|due\s+by|complete\s+by|submit\s+by|before|expires\s+on|scheduled\s+for|scheduled\s+on)\s*[:-]?\s*(.+)/i)?.[1];
  if (!explicit) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const iso = explicit.match(/^(\d{4})-(\d{2})-(\d{2})(?=$|T|[\s.,;])/);
  const monthFirst = explicit.match(/^([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i);
  const dayFirst = explicit.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})(?:,?\s+(\d{4}))?\b/i);
  const named = monthFirst || dayFirst;
  if (!iso && !named) return null;
  if (named) {
    const name = (monthFirst ? named[1] : named[2]).toLowerCase();
    const validNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    if (!validNames.includes(name) && !months.includes(name)) return null;
  }
  const month = iso ? Number(iso[2]) - 1 : months.indexOf((monthFirst ? named![1] : named![2]).slice(0, 3).toLowerCase());
  const day = Number(iso ? iso[3] : monthFirst ? named![2] : named![1]);
  const explicitYear = iso?.[1] || named?.[3];
  let year = explicitYear ? Number(explicitYear) : receivedAt.getUTCFullYear();
  const buildDay = () => {
    const value = new Date(Date.UTC(year, month, day));
    return month >= 0 && month < 12 && value.getUTCFullYear() === year && value.getUTCMonth() === month && value.getUTCDate() === day ? value : null;
  };
  let date = buildDay();
  if (!date) return null;
  const receivedDay = Date.UTC(receivedAt.getUTCFullYear(), receivedAt.getUTCMonth(), receivedAt.getUTCDate());
  if (!explicitYear && date.getTime() < receivedDay) {
    // Only infer the next year at the December/January boundary.
    if (receivedAt.getUTCMonth() !== 11 || month !== 0) return null;
    year++;
    date = buildDay();
    if (!date) return null;
  }
  const tail = explicit.slice((iso || named)![0].length);
  const time = tail.match(/^(?:T|\s+(?:at\s+)?)(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?(?=$|[\s.,;])/i);
  if (!time) {
    // A clock time or timezone outside the supported format requires manual review.
    if (/^(?:T|\s+(?:at\s+)?\d{1,2}(?::|\s*(?:am|pm)\b))/i.test(tail)) return null;
    return date;
  }
  if (!time[5] || !time[2] && !time[4]) return null;
  let hour = Number(time[1]);
  const minute = Number(time[2] || 0), second = Number(time[3] || 0);
  if (minute > 59 || second > 59 || (time[4] ? hour < 1 || hour > 12 : hour > 23)) return null;
  if (time[4]) hour = hour % 12 + (time[4].toLowerCase() === 'pm' ? 12 : 0);
  const zone = time[5].toUpperCase();
  let offset = 0;
  if (/^[+-]/.test(zone)) {
    const digits = zone.slice(1).replace(':', '');
    const zoneHour = Number(digits.slice(0, 2)), zoneMinute = Number(digits.slice(2));
    if (zoneHour > 14 || zoneMinute > 59 || zoneHour === 14 && zoneMinute !== 0) return null;
    offset = (zoneHour * 60 + zoneMinute) * (zone[0] === '+' ? 1 : -1);
  }
  return new Date(date.getTime() + ((hour * 60 + minute - offset) * 60 + second) * 1000);
}
