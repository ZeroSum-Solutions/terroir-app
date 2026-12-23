import { isYear } from "../said/tokens";

const LINK = "(?:-(?=note\\b)|(?<=-)note\\b|\\s*[:#]|\\s*\\.(?=\\s|\\d)|\\s+(?:note|number|num|no|nr|code|is|was)\\b(?![._/-]\\w)\\.?)*";
const KEYED = new RegExp(`\\b(purchase\\s+order|reference|ref|invoice|inv|delivery|po)\\b(?![-_/]\\s*\\d)(${LINK})\\s*(?:(purchase\\s+order|reference|ref|invoice)\\b${LINK}\\s*)?`, "gi");
/** A code that says what it is by itself: "INV-9", "PO-1234". */
const CODE = /(?<![\w/-])(?:inv|po|del|ref|grn)[-_/]?\d[a-z0-9._/-]*/i;
const TOKEN = /^(?:(?:inv|po)\s+(?=\d))?[a-z0-9][a-z0-9._/-]*/i;
const MEASURED = /^\s*(?:sealed\s+)?(?:bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in|boxes|ml|cl|l|lit(?:er|re)s?)\b/i;
/** Words after "ref" that are no reference, also in capitals: "REF TO FOLLOW", "the invoice is wrong". */
const NO_CODE = new Set(["a", "an", "and", "for", "from", "in", "later", "missing", "none", "not", "of", "on", "pending", "please", "same", "tba", "tbc", "tbd", "that", "the", "this", "to", "unchanged", "unknown", "with", "wrong", "yet"]);
/** What a reference is said not to be: "not INV-9", "no longer invoice 9". */
const DENIED = /\b(?:not|no\s+longer|never|without|instead\s+of|rather\s+than|(?:is|was|do|did|does)n['’]?t)\s+(?:(?:use|the|an?|under|its?|with|for)\s+)*$/i;
const MAX_LENGTH = 64;
/** "ref 1,234" goes on after its comma, so "1" is not the whole code. */
const CODE_ENDS = /^(?:$|\s|[,;.)!?]+(?:\s|$))/;

type Found = { start: number; end: number; ref?: string };

/** One reference, without `ref` when what follows is not one clean code. */
function findReference(text: string): Found | null {
  for (const match of text.matchAll(KEYED)) {
    const [all, key, link, second] = match;
    const at = match.index + all.length, rest = text.slice(at);
    const token = TOKEN.exec(rest)?.[0];
    // "Po Valley" and "Special Delivery" start or are names; "PO ABC" and ", delivery note abc" after one are not.
    const before = text.slice(0, match.index);
    const mayBeName = second === undefined && !/[:#]|note|num|\bn(?:o|r)\b|code/i.test(link) && /^(?:delivery|inv|po)$/i.test(key) && (/^delivery$/i.test(key) ? !/[,;(–-]\s*$/.test(before) : /^[A-Z][a-z]/.test(key) || /(?:\bof|\d|^)\s*$/i.test(before));
    if (token === undefined) {
      const broken = /^[^\s,;.)!?]*[a-z0-9]\S*/i.exec(rest)?.[0];
      if (mayBeName || broken === undefined) continue;
      return { start: match.index, end: at + broken.length };
    }
    const code = token.replace(/[._/-]+$/, ""), after = rest.slice(token.length);
    // "The delivery was 12 bottles" and "a delivery of 6" give amounts, not references.
    if (/^\d+(?:\.\d+)?$/.test(code) && MEASURED.test(after)) continue;
    // "Special Delivery 2020" and "Po Valley Red" are wines: there, only a code with a digit that is no year will do.
    const plain = second === undefined && !/[:#.]|n(?:o|r|um|umber|ote)\b|code/i.test(link) && /^(?:delivery|inv|po)$/i.test(key);
    const sayable = /^\s*(?:$|[,;.)!?])/.test(after) && !mayBeName;
    if (plain && ((!/\d/.test(code) && !sayable) || (/^delivery$/i.test(key) && isYear(code)))) continue;
    const next = /^\s+([a-z0-9._/-]*\d[a-z0-9._/-]*)([\s\S]*)$/i.exec(after);
    const another = next !== null && !MEASURED.test(next[2]) && !MEASURED.test(next[1].replace(/^[\d.]+/, "")) && (!isYear(next[1]) || !/[a-z]/i.test(code));
    // With no digit in it, only capitals tell a code from a word: "BETA", and not "pending".
    const clean = !DENIED.test(before) && (/\d/.test(code) || code === code.toUpperCase()) && !NO_CODE.has(code.toLowerCase()) && code.length <= MAX_LENGTH && !another && CODE_ENDS.test(after);
    return { start: match.index, end: at + token.length, ...(clean ? { ref: code } : {}) };
  }
  const code = CODE.exec(text);
  if (!code) return null;
  const end = code.index + code[0].length, ref = code[0].replace(/[._/-]+$/, "");
  const clean = !DENIED.test(text.slice(0, code.index)) && ref.length <= MAX_LENGTH && CODE_ENDS.test(text.slice(end));
  return { start: code.index, end, ...(clean ? { ref } : {}) };
}

const without = (text: string, { start, end }: Found) => `${text.slice(0, start).replace(/[\s,;(–-]*(?:\b(?:and|with|under|on|against|the|its)\s+)*$/i, "")} ${text.slice(end).replace(/^[\s)]+/, "")}`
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
