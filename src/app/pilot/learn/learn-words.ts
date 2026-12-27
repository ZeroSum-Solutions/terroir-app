/** "Dec 26, 2026", by the reader's own clock. Only for what is drawn after a read, never on the server. */
export const dayOf = (at: string, locale?: string, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(at));
