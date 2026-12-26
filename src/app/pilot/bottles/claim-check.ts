import { CLAIM_WORDS_MAX, claimDateSchema, claimIsAhead, claimSchema, type Claim } from "@/domains/pilot/bottles/port";

export type ClaimField = "kind" | "when" | "words" | "source" | "confidence";
export type ClaimProblems = Partial<Record<ClaimField, string>>;
/** In the order of the form, so the first problem is the first field that needs work. */
export const CLAIM_FIELDS: readonly ClaimField[] = ["kind", "when", "words", "source", "confidence"];

/** A tab is a space, and control characters and half letters go. Null when nothing is left. */
const tidy = (typed: string) => typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;

/** As much of the date as was typed: null for none of it, or what is wrong with it. */
function dateOf(year: string, month: string, day: string, now: Date): { when: string | null } | { problem: string } {
  if (!year && !month && !day) return { when: null };
  if (!year) return { problem: "Add the year too, or leave out the date." };
  if (day && !month) return { problem: "Add the month too, or leave out the day." };
  const when = [year, month, day].filter(Boolean).join("-");
  if (!claimDateSchema.safeParse(when).success) return { problem: month && day ? "This date isn’t in the calendar. Use a year from 1800 on, like 2019." : "Use a year from 1800 on, like 2019." };
  return claimIsAhead(when, now) ? { problem: "That date is still to come. Choose an earlier one, or leave it out." } : { when };
}

/** What the form says, or what is still wrong with it. Nothing is filled in for the person. */
export function checkClaim(form: FormData, now = new Date()): { claim: Claim } | { problems: ClaimProblems } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const [kind, words, date] = [text("kind"), tidy(String(form.get("words") ?? "")), dateOf(text("year"), text("month"), text("day"), now)];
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
