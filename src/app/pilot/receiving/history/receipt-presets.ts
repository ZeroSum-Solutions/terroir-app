export type ReceiptDatePresetId = "today" | "7d" | "30d" | "month";

export type ReceiptDatePreset = {
  id: ReceiptDatePresetId;
  label: string;
  first: string;
  last: string;
};

/** Formats a local Date as YYYY-MM-DD for `<input type="date">`. */
export function localDateInput(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addLocalDays(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
}

/** Resolves a preset id against the current local date (even if its button would be omitted today). */
export function resolveReceiptDatePreset(id: ReceiptDatePresetId, now: Date = new Date()): ReceiptDatePreset {
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const today = localDateInput(todayDate);
  switch (id) {
    case "today":
      return { id: "today", label: "Today", first: today, last: today };
    case "7d":
      return { id: "7d", label: "Last 7 days", first: localDateInput(addLocalDays(todayDate, -6)), last: today };
    case "30d":
      return { id: "30d", label: "Last 30 days", first: localDateInput(addLocalDays(todayDate, -29)), last: today };
    case "month":
      return { id: "month", label: "This month", first: localDateInput(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1)), last: today };
  }
}

/**
 * Quick date ranges in the device's local clock.
 * Omits "This month" whenever its range duplicates an earlier preset (the 1st, 7th, or 30th of a month).
 */
export function buildReceiptDatePresets(now: Date = new Date()): ReceiptDatePreset[] {
  const presets: ReceiptDatePreset[] = [
    resolveReceiptDatePreset("today", now),
    resolveReceiptDatePreset("7d", now),
    resolveReceiptDatePreset("30d", now),
  ];
  const month = resolveReceiptDatePreset("month", now);
  if (!presets.some((item) => item.first === month.first && item.last === month.last)) {
    presets.push(month);
  }
  return presets;
}
