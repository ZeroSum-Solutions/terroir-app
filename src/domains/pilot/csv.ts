/** Quoting handles CSV syntax; a leading apostrophe also prevents spreadsheet formulas. */
export function csvCell(value: string | number | null): string {
  const raw = value === null ? "" : String(value);
  const normalized = raw.normalize("NFKC");
  let prefix = 0;
  while (prefix < normalized.length && (normalized[prefix].trim() === "" || normalized.charCodeAt(prefix) < 32 || normalized.charCodeAt(prefix) === 127)) prefix += 1;
  const controlFirst = raw.length > 0 && (raw.charCodeAt(0) < 32 || raw.charCodeAt(0) === 127);
  const safe = ["=", "+", "-", "@"].includes(normalized[prefix] ?? "") || controlFirst ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}
