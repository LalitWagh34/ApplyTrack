export function followUpCadenceDays(preferences: unknown): number {
  const value = preferences && typeof preferences === 'object' ? (preferences as Record<string, unknown>).followUpCadenceDays : undefined;
  return typeof value === 'number' && [4, 7, 10, 14].includes(value) ? value : 7;
}
export function nextFollowUpDate(base: Date, preferences: unknown): Date {
  return new Date(base.getTime() + followUpCadenceDays(preferences) * 86_400_000);
}
