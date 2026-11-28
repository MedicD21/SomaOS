/** A leave type's use-count limit and minimum length, as the admin pages show it. Plain module: server and client. */
export type UseLimit = { count: number | null; period: 'calendar_year' | 'rolling_12_months' | null; minHours: number | null };

const PERIOD_LABEL: Record<string, string> = { calendar_year: 'per calendar year', rolling_12_months: 'per 12 months (rolling)' };

/** "2 uses per calendar year, at least 2 h each", in words; null when there is no limit. */
export function describeUseLimit(l: UseLimit): string | null {
  const parts: string[] = [];
  if (l.count !== null && l.period) parts.push(`${l.count} ${l.count === 1 ? 'use' : 'uses'} ${PERIOD_LABEL[l.period]}`);
  if (l.minHours !== null) parts.push(`at least ${l.minHours} h each`);
  return parts.length ? parts.join(', ') : null;
}
