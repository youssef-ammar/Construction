/** Calendar dates travel as YYYY-MM-DD and are stored as UTC midnight. */
export const toDay = (value: Date | null | undefined): string | null => value?.toISOString().slice(0, 10) ?? null;
export const fromDay = (value: string): Date => new Date(`${value.slice(0, 10)}T00:00:00Z`);
export const optionalDay = (value: string | null | undefined): Date | null | undefined =>
  value === undefined ? undefined : value ? fromDay(value) : null;
export const addDays = (day: string, count: number): string => toDay(new Date(fromDay(day).getTime() + count * 86_400_000))!;
/** "Today" depends on where the company works, not on the server. */
export const todayIn = (timezone: string, now = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
export const isMonday = (day: string): boolean => fromDay(day).getUTCDay() === 1;
