/** Bounded RFC4180 text parser. Imported values are data, never formulas or identity authority. */
export const MAX_RECEIVING_CSV_BYTES = 65536;
export type CsvReviewRow = { row: number; product: string; packageCount: string; sourceRef: string; issues: string[] };
export function parseReceivingCsvTable(text: string): string[][] {
  if (new TextEncoder().encode(text).length > MAX_RECEIVING_CSV_BYTES) throw new Error("CSV must be at most 64 KB.");
  const source = text.replace(/^\uFEFF/, ""); const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false; let closed = false;
  function field() { if (cell.length > 2000) throw new Error("CSV cell exceeds 2000 characters."); row.push(cell); cell = ""; closed = false; }
  function line() { field(); if (row.some((value) => value !== "")) rows.push(row); row = []; if (rows.length > 101) throw new Error("Review at most 100 CSV rows at a time."); }
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) { if (char === '"') { if (source[index + 1] === '"') { cell += '"'; index += 1; } else { quoted = false; closed = true; } } else cell += char; continue; }
    if (char === '"') { if (cell || closed) throw new Error("Malformed CSV quotes."); quoted = true; }
    else if (char === ",") field();
    else if (char === "\n" || char === "\r") { if (char === "\r" && source[index + 1] === "\n") index += 1; line(); }
    else { if (closed) throw new Error("Malformed CSV quotes."); cell += char; }
  }
  if (quoted) throw new Error("Unclosed CSV quote."); if (cell || row.length || closed) line();
  return rows;
}
export function parseReceivingCsv(text: string): CsvReviewRow[] {
  const rows = parseReceivingCsvTable(text);
  if (!rows.length || rows[0].join(",") !== "product,package_count,source_ref") throw new Error("Use headers product,package_count,source_ref in that order.");
  if (rows.length === 1) throw new Error("Add at least one delivery row.");
  return rows.slice(1).map((cells, index) => {
    if (cells.length !== 3) throw new Error(`CSV row ${index + 2} needs exactly three cells.`);
    const [product, packageCount, sourceRef] = cells.map((value) => value.trim());
    const issues: string[] = [];
    if (!product || product.length > 200 || /[\u0000-\u001f]/.test(product)) issues.push("Enter a product description of at most 200 characters.");
    if (!/^[0-9]{1,10}$/.test(packageCount) || Number(packageCount) < 1 || Number(packageCount) > 2147483647) issues.push("Enter a positive whole package count.");
    if (!sourceRef || sourceRef.length > 400 || /[\u0000-\u001f]/.test(sourceRef)) issues.push("Enter a delivery reference of at most 400 characters.");
    return { row: index + 2, product, packageCount, sourceRef, issues };
  });
}
