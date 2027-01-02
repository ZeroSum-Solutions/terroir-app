import { CLAIM_WORDS_MAX, claimDateSchema, claimIsAhead, claimSchema, type Claim, type ClaimCommand, type HistoryEntry } from "@/domains/pilot/bottles/port";

/** A line of the history that the owner wrote. */
export type ClaimEntry = Extract<HistoryEntry, { kind: "claim" }>;
export type ClaimField = "kind" | "when" | "words" | "source" | "confidence";
export type ClaimProblems = Partial<Record<ClaimField, string>>;
/** In the order of the form, so the first problem is the first field that needs work. */
export const CLAIM_FIELDS: readonly ClaimField[] = ["kind", "when", "words", "source", "confidence"];

/** A tab and the breaks that some programs paste are a space. Other control characters than a new line go, and half letters. Null when nothing is left. */
export const tidy = (typed: string) => typed.replace(/[\t\v\f\u0085]/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;

/** As much of the date as was typed: null for none of it, or what is wrong with it. */
function dateOf(year: string, month: string, day: string, now: Date): { when: string | null } | { problem: string } {
  if (!year && !month && !day) return { when: null };
  if (!year) return { problem: "Add the year too, or leave out the date." };
  if (day && !month) return { problem: "Add the month too, or leave out the day." };
  if (/^\d{4}$/.test(year) && claimIsAhead(year, now)) return { problem: "That year is still to come. Use one like 2019, or leave out the date." };
  const when = [year, month, day].filter(Boolean).join("-");
  if (!claimDateSchema.safeParse(when).success) return { problem: month && day ? "This date isn’t in the calendar. Use a year from 1800 on, like 2019." : "Use a year from 1800 on, like 2019." };
  return claimIsAhead(when, now) ? { problem: "That date is still to come. Choose an earlier one, or leave it out." } : { when };
}

/** What the form says, or what is still wrong with it. Nothing is filled in for the person. */
function checkClaim(form: FormData, now: Date): { claim: Claim } | { problems: ClaimProblems } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const [kind, words, date] = [text("kind"), tidy(text("words")), dateOf(text("year"), text("month"), text("day"), now)];
  const problems: ClaimProblems = {
    ...(kind ? {} : { kind: "Choose what happened." }),
    ...("problem" in date ? { when: date.problem } : {}),
    ...(kind === "other" && words === null ? { words: "Say what happened." } : {}),
    ...(words !== null && words.length > CLAIM_WORDS_MAX ? { words: `Use at most ${CLAIM_WORDS_MAX} characters.` } : {}),
    ...(text("source") ? {} : { source: "Choose how you know." }),
    ...(text("confidence") ? {} : { confidence: "Choose how sure you are." }),
  };
  if (Object.keys(problems).length > 0 || "problem" in date) return { problems };
  return { claim: claimSchema.parse({ kind, when: date.when, words, source: text("source"), confidence: text("confidence") }) };
}

export const isSameClaim = (one: Claim, other: Claim) => CLAIM_FIELDS.every((name) => one[name] === other[name]);

/** The command for what the form says, or what is still wrong with it. `entryId` is the line that it replaces, or null for a new one. `says`: what that line says now, when the page has it. */
export function checkTold(bottleId: string, entryId: string | null, form: FormData, says: Claim | null = null, now = new Date()): { commands: ClaimCommand[] } | { problems: ClaimProblems } {
  const checked = checkClaim(form, now);
  if ("problems" in checked) return checked;
  // A bottle holds a hundred of these, and the same words twice say nothing.
  if (says && isSameClaim(checked.claim, says)) return { problems: { kind: "It says all this already. Change something, or cancel." } };
  return { commands: [entryId === null ? { kind: "add_claim", bottleId, ...checked } : { kind: "correct_claim", bottleId, entryId, ...checked }] };
}
