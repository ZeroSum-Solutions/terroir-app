import { ITEM_KINDS, REASONS, type ItemKind, type Reason, type SafetyRead } from "@/domains/pilot/safety/port";
import { readingTime } from "@/domains/setup/reading-time";

/** The Safety page in plain words. */
type MyReport = SafetyRead<"reports">["rows"][number];
type Notice = SafetyRead<"notices">["rows"][number];
type Suspension = NonNullable<SafetyRead<"standing">["suspension"]>;

/** A time inside a sentence: "today, 6:42 PM" or "Mar 4, 6:42 PM". */
export const when = (at: string) => readingTime(at).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase());

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "a post", "an enquiry". */
export const aKind = (kind: ItemKind) => `${/^[aeiou]/.test(ITEM_KINDS[kind]) ? "an" : "a"} ${ITEM_KINDS[kind]}`;

export const because = (rule: Reason) => `Reason: ${REASONS[rule].toLowerCase()}.`;

export const OUTCOMES: Record<MyReport["outcome"], string> = {
  waiting: "Waiting for a moderator.",
  acted: "A moderator acted on it.",
  not_acted: "A moderator looked at it and took no action.",
  reversed: "A moderator acted on it, and later took that back.",
};

const suspended = (until: string | null) => (until === null ? "until a moderator ends it" : `until ${when(until)}`);
export const suspensionWords = ({ until }: Pick<Suspension, "until">) => `Your account is suspended ${suspended(until)}.`;

export function noticeWords({ action, kind, madeAt, until }: Pick<Notice, "action" | "kind" | "madeAt" | "until">): string {
  const it = kind === "member_profile" ? "your profile" : madeAt === null ? `${aKind(kind)} of yours` : `your ${ITEM_KINDS[kind]} from ${when(madeAt)}`;
  switch (action) {
    // Nothing about now: a later decision may have brought it back.
    case "hide": return `A moderator hid ${it}.`;
    case "restore": return `A moderator brought back ${it}.`;
    case "warn": return `A moderator warned you about ${it}.`;
    case "suspend": return `A moderator suspended your account ${suspended(until)}, because of ${it}.`;
    case "lift": return "A moderator ended your suspension.";
  }
}
