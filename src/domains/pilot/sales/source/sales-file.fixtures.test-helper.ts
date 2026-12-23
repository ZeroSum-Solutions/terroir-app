import type { SalesFileProfile } from "./profile";

export const bytes = (text: string) => new TextEncoder().encode(text);
export const lines = (...rows: string[]) => bytes(`${rows.join("\n")}\n`);

/** Words that stand for data that must never leave the reader. */
export const PRIVATE_WORDS = ["PRIVATE-SERVER", "PRIVATE-GUEST", "PRIVATE-CARD"];

/** Comma-separated, with a byte order mark, CRLF, quotes, a comma and accents, and columns nobody mapped. */
export const QUOTED_HEADINGS = "Check,Line,Server,Item code,Item,Qty,Status,Date,Time,Price,Guest,Card";
export const QUOTED_FILE = bytes(`\uFEFF${[
  QUOTED_HEADINGS,
  '1001,1,PRIVATE-SERVER,W-1,"Château Exemple, ""Réserve"", verre",2,Sold,12/05/2026,7:30 PM,$14.00,PRIVATE-GUEST,PRIVATE-CARD',
  "1001,2,PRIVATE-SERVER,W-2,Grüner Beispiel,1.00,Voided,12/05/2026,7:31 PM,,PRIVATE-GUEST,PRIVATE-CARD",
  "1002,1,PRIVATE-SERVER,W-1,Château Exemple,1,Returned,12/05/2026,12:05 AM,\"$1,014.50\",PRIVATE-GUEST,PRIVATE-CARD",
].join("\r\n")}\r\n`);
export const quotedProfile: SalesFileProfile = {
  version: 1, separator: ",", decimalMark: ".",
  identity: { kind: "check_and_line", check: "Check", line: "Line" }, revision: null, revisionSequence: null,
  itemKey: "Item code", itemLabel: "Item", quantity: "Qty", negativeQuantity: "problem",
  unit: { kind: "fixed", unit: "glass" },
  status: { kind: "column", column: "Status", words: [{ text: "Sold", means: "sale" }, { text: "Voided", means: "void" }, { text: "Returned", means: "refund" }] },
  occurredAt: { kind: "date_and_time", date: "Date", time: "Time", order: "mdy", clock: "12h" },
  unitPrice: { column: "Price", currency: "USD" },
};

/** Semicolons, decimal commas, day first, date and time together, and no line id. */
export const SEMICOLON_HEADINGS = "Artikel;Menge;Zeit;Preis;Kellner";
export const semicolonProfile: SalesFileProfile = {
  version: 1, separator: ";", decimalMark: ",",
  identity: { kind: "derived", check: null }, revision: null, revisionSequence: null,
  itemKey: null, itemLabel: "Artikel", quantity: "Menge", negativeQuantity: "refund",
  unit: { kind: "fixed", unit: "serving" }, status: { kind: "fixed", status: "sale" },
  occurredAt: { kind: "together", column: "Zeit", order: "dmy", clock: "24h" },
  unitPrice: { column: "Preis", currency: "EUR" },
};
/** The fewest columns: a line id, a full time, a quantity and an item. */
export const plainProfile: SalesFileProfile = {
  version: 1, separator: ",", decimalMark: ".",
  identity: { kind: "line", line: "id" }, revision: null, revisionSequence: null,
  itemKey: null, itemLabel: "item", quantity: "qty", negativeQuantity: "problem",
  unit: { kind: "fixed", unit: "glass" }, status: { kind: "fixed", status: "sale" },
  occurredAt: { kind: "with_offset", column: "at" }, unitPrice: null,
};
export const NEW_YORK = "America/New_York";
export const BERLIN = "Europe/Berlin";
