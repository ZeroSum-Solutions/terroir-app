import { isYear } from "../follow-up/amounts";

const LINK = "(?:\\s*[:#]|\\s*\\.(?=\\s|\\d)|\\s+(?:note|number|num|no|nr|code|is|was)\\b\\.?)*";
const KEYED = new RegExp(`\\b(purchase\\s+order|reference|ref|invoice|inv|delivery|po)\\b(?![-_/]\\s*\\d)(${LINK})\\s*(?:(purchase\\s+order|reference|ref|invoice)\\b${LINK}\\s*)?`, "gi");
/** A code that says what it is by itself: "INV-9", "PO-1234". */
const CODE = /(?<![\w/-])(?:inv|po|del|ref|grn)[-_/]?\d[a-z0-9._/-]*/i;
const TOKEN = /^(?:(?:inv|po)\s+(?=\d))?[a-z0-9][a-z0-9._/-]*/i;
const MEASURED = /^\s*(?:sealed\s+)?(?:bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in|boxes|ml|cl|l|lit(?:er|re)s?)\b/i;
/** Words after "ref" that are no reference: "ref to follow", "the invoice is wrong". */
const NO_CODE = new Set(["a", "an", "and", "for", "from", "in", "later", "missing", "none", "not", "of", "on", "please", "same", "tbc", "that", "the", "this", "to", "unknown", "with", "wrong"]);
const MAX_LENGTH = 64;

type Found = { start: number; end: number; ref?: string };

/** One reference, without `ref` when what follows is not one clean code. */
function findReference(text: string): Found | null {
  for (const match of text.matchAll(KEYED)) {
    const [all, key, link, second] = match;
    const at = match.index + all.length, rest = text.slice(at);
    const token = TOKEN.exec(rest)?.[0];
    if (token === undefined) continue;
    const code = token.replace(/[._/-]+$/, ""), after = rest.slice(token.length);
    // "The delivery was 12 bottles" and "a delivery of 6" give amounts, not references.
    if (/^\d+(?:\.\d+)?$/.test(code) && MEASURED.test(after)) continue;
    // "Special Delivery 2020" and "Po Valley Red" are wines: there, only a code with a digit that is no year will do.
    const plain = second === undefined && !/[:#.]|n(?:o|r|um|umber|ote)\b|code/i.test(link) && /^(?:delivery|inv|po)$/i.test(key);
    if (plain && (!/\d/.test(code) || (/^delivery$/i.test(key) && isYear(code)))) continue;
    const next = /^\s+([a-z0-9._/-]*\d[a-z0-9._/-]*)([\s\S]*)$/i.exec(after);
    const another = next !== null && !MEASURED.test(next[2]) && !MEASURED.test(next[1].replace(/^[\d.]+/, "")) && (!isYear(next[1]) || !/[a-z]/i.test(code));
    const clean = !NO_CODE.has(code.toLowerCase()) && code.length <= MAX_LENGTH && !another && /^(?:$|[\s,;.)!?])/.test(after);
    return { start: match.index, end: at + token.length, ...(clean ? { ref: code } : {}) };
  }
  const code = CODE.exec(text);
  if (!code) return null;
  const end = code.index + code[0].length;
  return { start: code.index, end, ...(/^(?:$|[\s,;.)!?])/.test(text.slice(end)) ? { ref: code[0].replace(/[._/-]+$/, "").slice(0, MAX_LENGTH) } : {}) };
}

const without = (text: string, { start, end }: Found) => `${text.slice(0, start).replace(/[\s,;(–-]*(?:\b(?:and|with|under|the|its)\s+)*$/i, "")} ${text.slice(end).replace(/^[\s)]+/, "")}`
  .replace(/\s+([,;])/g, "$1").replace(/^[\s,;:]+|[\s,;:]+$/g, "");

/**
 * The delivery's reference, read whole: "invoice no. 42", "ref BETA", "INV-9".
 * One parser for the first message and every reply. `unclear`: there is one,
 * but it isn't one clean code, so none of it is used.
 */
export function takeReference(text: string): { text: string; ref?: string; unclear?: true } {
  const first = findReference(text);
  if (!first) return { text };
  const rest = without(text, first);
  if (first.ref === undefined) return { text: rest, unclear: true };
  const second = findReference(rest);
  if (!second) return { text: rest, ref: first.ref };
  return second.ref === first.ref ? { text: without(rest, second), ref: first.ref } : { text: rest, unclear: true };
}

export const REFERENCE_UNCLEAR = "The reference isn’t one clear code, so it wasn’t used and no delivery was prepared. Say the whole delivery again with one reference, such as “Receive 6 bottles of Nebbiolo, ref INV-42”.";
