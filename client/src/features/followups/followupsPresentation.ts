import type { PendingFollowUp } from './types/followup.types.js';

export function filterFollowUps(items: PendingFollowUp[], search: string): PendingFollowUp[] {
  const query = search.trim().toLowerCase();
  const due = (item: PendingFollowUp) => {
    const value = Date.parse(item.nextFollowUpDate || '');
    return Number.isFinite(value) ? value : Infinity;
  };
  return items.filter(item => !query || `${item.companyName} ${item.roleTitle}`.toLowerCase().includes(query))
    .sort((a, b) => due(a) - due(b) || a.companyName.localeCompare(b.companyName) || a.applicationId.localeCompare(b.applicationId));
}

export function followUpDueLabel(value: string | null | undefined, now = Date.now()): string {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return 'Due date unavailable';
  const today = new Date(now);
  const calendarDay = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const days = Math.round((calendarDay(today) - calendarDay(date)) / 86_400_000);
  return days > 0 ? `${days} day${days === 1 ? '' : 's'} overdue` : days === 0 ? 'Due today' : 'Upcoming';
}
