import { SETUP_WINE_BATCH_LIMIT, wineLineSchema, type WineLine } from "./onboarding-contract";

/**
 * Reads a wine list pasted from a spreadsheet or a CSV file. Columns, in order: producer, wine, vintage, bottle size.
 * A first row naming the columns is skipped. Commas and tabs both separate columns; double quotes may wrap a value.
 * Nothing is dropped silently: every row becomes either a wine to review or a problem with its reason.
 */
export const DEFAULT_VOLUME_ML = 750;

export type ParsedWine = { row: number; line: WineLine; assumedSize: boolean };
export type WineProblem = { row: number; text: string; reason: string };
export type ParsedWineList = { wines: ParsedWine[]; problems: WineProblem[]; tooMany: boolean };

const HEADER_FIRST = new Set(["producer", "maker", "winery", "domaine", "estate"]);
const HEADER_SECOND = new Set(["wine", "name", "wine name", "cuvee", "cuvée", "label"]);
function isHeader(cells: string[]): boolean {
  return HEADER_FIRST.has((cells[0] ?? "").toLowerCase()) && HEADER_SECOND.has((cells[1] ?? "").toLowerCase());
}

export function splitRow(text: string): string[] {
  const delimiter = text.includes("\t") ? "\t" : ",";
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\"" && text[index + 1] === "\"") { cell += "\""; index += 1; }
      else if (char === "\"") quoted = false;
      else cell += char;
    } else if (char === "\"" && cell.trim() === "") { quoted = true; cell = ""; }
    else if (char === delimiter) { cells.push(cell.trim()); cell = ""; }
    else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

export function parseVintage(value: string): Pick<WineLine, "vintageKind" | "vintageYear"> | null {
  const text = value.trim().toLowerCase();
  if (text === "" || text === "unknown" || text === "?") return { vintageKind: "unknown" };
  if (["nv", "n/v", "non-vintage", "non vintage", "nonvintage"].includes(text)) return { vintageKind: "non_vintage" };
  if (/^\d{4}$/.test(text)) {
    const year = Number(text);
    return year >= 1800 && year <= 2200 ? { vintageKind: "year", vintageYear: year } : null;
  }
  return null;
}

/** "750", "750ml", "750 ml", "75cl", "1.5L", "1,5 l" → millilitres. Blank → null (the caller assumes 750 ml). */
export function parseVolume(value: string): number | null | "invalid" {
  const text = value.trim().toLowerCase().replace(",", ".").replace(/\s+/g, "");
  if (text === "") return null;
  const match = /^(\d+(?:\.\d+)?)(ml|cl|l)?$/.exec(text);
  if (!match) return "invalid";
  const amount = Number(match[1]);
  const unit = match[2] ?? (amount < 30 ? "l" : "ml");
  const ml = Math.round(unit === "l" ? amount * 1000 : unit === "cl" ? amount * 10 : amount);
  return ml >= 50 && ml <= 30000 ? ml : "invalid";
}

export function wineIdentity(line: WineLine): string {
  return [line.producer, line.wine, line.vintageKind, line.vintageYear ?? "", line.volumeMl]
    .map((part) => String(part).trim().toLowerCase()).join("|");
}

export function parseWineList(text: string): ParsedWineList {
  const rows = text.split(/\r\n|\n|\r/);
  const wines: ParsedWine[] = [];
  const problems: WineProblem[] = [];
  const seen = new Map<string, number>();
  rows.forEach((raw, index) => {
    const row = index + 1;
    if (raw.trim() === "") return;
    const cells = splitRow(raw);
    if (index === 0 && isHeader(cells)) return;
    const [producer = "", wine = "", vintage = "", size = "", ...extra] = cells;
    const problem = (reason: string) => problems.push({ row, text: raw.trim(), reason });
    if (extra.some((cell) => cell !== "")) return problem("Has more than four columns. Use producer, wine, vintage, bottle size.");
    if (producer === "") return problem("The producer is missing.");
    if (wine === "") return problem("The wine name is missing.");
    const parsedVintage = parseVintage(vintage);
    if (!parsedVintage) return problem(`"${vintage}" is not a vintage. Use a year such as 2019, or NV.`);
    const volume = parseVolume(size);
    if (volume === "invalid") return problem(`"${size}" is not a bottle size. Use a size such as 750 ml or 1.5 L.`);
    const candidate = { producer, wine, ...parsedVintage, volumeMl: volume ?? DEFAULT_VOLUME_ML };
    const checked = wineLineSchema.safeParse(candidate);
    if (!checked.success) return problem("A name is too long or has characters that can't be saved.");
    const identity = wineIdentity(checked.data);
    const earlier = seen.get(identity);
    if (earlier !== undefined) return problem(`Same wine as row ${earlier}.`);
    seen.set(identity, row);
    wines.push({ row, line: checked.data, assumedSize: volume === null });
  });
  return { wines, problems, tooMany: wines.length > SETUP_WINE_BATCH_LIMIT };
}

export function describeVintage(line: Pick<WineLine, "vintageKind" | "vintageYear">): string {
  if (line.vintageKind === "year") return String(line.vintageYear);
  return line.vintageKind === "non_vintage" ? "NV" : "Vintage not known";
}

export function describeVolume(volumeMl: number): string {
  return volumeMl >= 1000 && volumeMl % 100 === 0 ? `${volumeMl / 1000} L` : `${volumeMl} ml`;
}
