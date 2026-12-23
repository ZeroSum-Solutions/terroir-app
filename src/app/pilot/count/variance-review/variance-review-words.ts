import { mlWords, plainReason, reportNotes, venueTime } from "@/domains/pilot/reconciliation/plain-words";
import type { UncomparedWine, VarianceRecord, VarianceReviewView, VarianceWine } from "./variance-review-view";

/** Staff words for the terms the comparison is written in. Longest first. */
const TERMS: readonly (readonly [RegExp, string])[] = [
  [/^Opening count is missing for this package, and too much has changed\b.*$/, "There’s no earlier count of this wine, and too much has changed to check whether its earlier deliveries were used up"],
  [/^Opening and closing counts\b/, "The first and last counts"],
  [/\bopening and closing counts\b/gi, "first and last counts"],
  [/\bbottles\/lots\b/gi, "bottles"],
  [/\bthis closing count\b/gi, "this count"],
  [/\bopening count\b/gi, "first count"],
  [/\bclosing count\b/gi, "last count"],
  [/\bcounted at closing\b/gi, "counted the last time"],
  [/\bat closing\b/gi, "at the last count"],
  [/\bcount lines\b/gi, "counted lines"],
];
/** A sentence still holding one of these is dropped for a plainer one. */
const JARGON = /\b(?:pos|reconcil\w*|packages?|pkg|lots?|sessions?|cut-?off|revisions?|variances?|unavailable|scoped?|committed|source|unmapped|parameters?|ledger|synthetic|events?|observations?|ids?|null)\b|[0-9a-f]{8}-[0-9a-f]{4}-|\d{4}-\d{2}-\d{2}T|_/i;

/** The server's sentence in staff words, or null when it can't be said plainly. */
function plainSentence(sentence: string): string | null {
  const plain = TERMS.reduce((text, [term, word]) => text.replace(term, word), sentence).trim();
  if (!plain || JARGON.test(plain)) return null;
  const capital = plain.charAt(0).toUpperCase() + plain.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}
const sentences = (text: string) => text.split(/(?<=\.)\s+/).filter(Boolean);
/** Every sentence that can be said plainly. */
const plainText = (text: string) => sentences(plainReason(text)).flatMap(item => plainSentence(item) ?? []).join(" ");

/** Why one wine can't be compared. */
export function uncomparedReason(wine: UncomparedWine): string {
  if (wine.reason === "ambiguous_revision") return "Some sales records for this wine don’t agree with each other.";
  const told = plainText(wine.message);
  if (told) return told;
  if (wine.counted === null) return "Nobody has counted this wine yet.";
  if (wine.window?.openingBasis === "none") return "There’s no earlier count to compare it with.";
  return "The records between its two counts aren’t complete enough to compare.";
}

/** What the reader must know about one comparison, such as a delivery it leaves out. */
export const wineNote = (wine: VarianceWine): string | null =>
  wine.note ? plainText(wine.note) || "Something recorded after this count isn’t part of this comparison." : null;

/** No count has been recorded, or none of these wines was in it. The panel says how to get a comparison instead. */
const NO_COUNT_YET = /^(?:No committed closing count session (?:was found|matched)|The closing count session has no counted packages)\b/;

/** What the whole report leaves out, beyond the reasons its wines already give. */
export function reviewNote(view: VarianceReviewView): string | null {
  const rows = view.packages.flatMap(item => item.status === "unavailable" ? [item] : []);
  const left = reportNotes(view.unavailableReason, rows).flatMap(sentences)
    .filter(item => view.packages.length > 0 || !NO_COUNT_YET.test(item));
  const plain = left.flatMap(item => plainSentence(item) ?? []);
  if (plain.length < left.length) plain.push(view.packages.length > 0 ? "Some records couldn’t be compared." : "The counts couldn’t be compared this time.");
  return plain.join(" ") || null;
}

/** A wine the catalog has no name for comes labelled with part of its ID. */
export const wineLabel = (label: string): string => label.replace(/^Package [0-9a-f]{8}(?= · |$)/i, "Wine with no name on record");

const MOVEMENT: Readonly<Record<string, string>> = {
  receive: "Delivery", "transfer in": "Transfer in", "transfer out": "Transfer out", waste: "Poured away", breakage: "Breakage",
  comp: "Comped glass", correction: "Stock correction", reverse: "Entry undone",
};
const STARTS: readonly (readonly [string, string])[] = [
  ["POS sale", "Sale"], ["POS void", "Voided sale"], ["POS refund", "Refunded sale"],
  ["Physical pour", "Pour"], ["Physical waste", "Poured away"], ["Event undo", "Entry undone"],
];
const KINDS: Readonly<Record<string, string>> = {
  movement: "Stock entry", observation: "Sales record", event: "Bottle entry", link: "Sale matched to its pour",
  unmapped: "Sale not matched to a wine", count: "Count",
};

function recordName({ kind, label }: VarianceRecord): string {
  const movement = /^Movement: (.+)$/.exec(label)?.[1];
  return (movement && Object.hasOwn(MOVEMENT, movement) ? MOVEMENT[movement] : undefined)
    ?? STARTS.find(([start]) => label.startsWith(start))?.[1]
    ?? (Object.hasOwn(KINDS, kind) ? KINDS[kind] : "Another record");
}
/** Only the amount: the rest of a record's detail is references. */
function recordAmount({ detail }: VarianceRecord): string | null {
  const counted = /^(\d+) sealed(?: \+ (\d+) ml open)?$/.exec(detail);
  if (counted) return `${counted[1]} sealed${Number(counted[2] ?? 0) > 0 ? ` and ${mlWords(Number(counted[2]))} open` : ""}`;
  const packages = /^(\d+) pkg$/.exec(detail);
  if (packages) return `${packages[1]} sealed`;
  const amount = /^([+-]?)(\d+) ml( open)?(?: ·|$)/.exec(detail);
  return amount ? `${amount[1] === "-" ? "−" : amount[1]}${mlWords(Number(amount[2]))}${amount[3] ?? ""}` : null;
}
export function recordWords(record: VarianceRecord, timeZone?: string): string {
  const at = record.occurredAt ? venueTime(record.occurredAt, timeZone) : null;
  return [recordName(record), recordAmount(record), at].filter(Boolean).join(" · ");
}

/** The two counts one wine was compared between. */
export function windowWords(window: VarianceWine["window"], timeZone?: string): string | null {
  if (!window) return null;
  const from = window.openingAt ? venueTime(window.openingAt, timeZone) : null;
  const to = venueTime(window.cutoff, timeZone);
  if (!to) return null;
  if (from) return window.openingBasis === "first_delivery" ? `None in stock on ${from}, then counted ${to}` : `Counted ${from}, then ${to}`;
  return window.closingSessionIds.length > 0 ? `Counted ${to}` : `Not counted by ${to}`;
}
