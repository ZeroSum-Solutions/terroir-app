import {
  CLOSING_ACTIONS, ITEM_KINDS, REASONS, SHARED_KINDS, type DecisionAction, type ItemKind, type ReportedItem, type SafetyRead,
} from "@/domains/pilot/safety/port";

import { when } from "../safety-words";

/** The desk in plain words. */
type Row = SafetyRead<"desk">["rows"][number];
type Ruling = SafetyRead<"case">["decisions"][number];

export const DESK = "/pilot/safety/desk";
export const caseUrl = ({ kind, id }: ReportedItem) => `${DESK}?${new URLSearchParams({ kind, id })}`;

const isShared = (kind: ItemKind) => (SHARED_KINDS as readonly ItemKind[]).includes(kind);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Post by Ana Test", and for what belongs to nobody in particular "Club". */
export function caseTitle({ item, about }: Pick<Row, "item" | "about">): string {
  const kind = capital(ITEM_KINDS[item.kind]);
  if (isShared(item.kind)) return kind;
  return `${kind} ${item.kind === "member_profile" ? "of" : "by"} ${about ? about.displayName : "someone who has left"}`;
}

/** "Hate, 2 times. Spam or a scam." */
export const reasonsWords = (reasons: Row["reasons"]) => reasons.map(({ reason, count }) => `${REASONS[reason]}${count > 1 ? `, ${count} times` : ""}.`).join(" ");

export const STATE: Record<Row["itemState"], string> = { visible: "People can see it now.", hidden: "It is hidden now.", deleted: "It has been deleted." };

const howLong = (until: string | null) => (until === null ? "until a moderator ends it" : `until ${when(until)}`);
export const runningWords = ({ until }: Pick<Ruling, "until">) => `This person is suspended ${howLong(until)}.`;

export function rulingWords({ action, until }: Pick<Ruling, "action" | "until">): string {
  switch (action) {
    case "dismiss": return "Took no action";
    case "hide": return "Hid it";
    case "restore": return "Brought it back";
    case "warn": return "Warned the person";
    case "suspend": return `Suspended the person ${howLong(until)}`;
    case "lift": return "Ended the suspension";
  }
}

/** What a moderator can choose, in the order the desk offers it, and what it does. */
export const ACTION_LABELS: Record<DecisionAction, string> = {
  dismiss: "Take no action", hide: "Hide it", restore: "Bring it back", warn: "Warn the person", suspend: "Suspend the person", lift: "End the suspension",
};
const EFFECTS: Record<DecisionAction, string> = {
  dismiss: "Nothing changes, and the person is not told.",
  hide: "Nobody else can see it until a moderator brings it back.",
  restore: "People can see it again.",
  warn: "Nothing is hidden.",
  suspend: "They can’t post, write or follow until it ends. They can still read, export their data and leave.",
  lift: "This ends every suspension of this person, from other cases too.",
};
export function effectWords(action: DecisionAction, { item, openReports }: Pick<Row, "item" | "openReports">): string {
  const closes = openReports > 0 && (CLOSING_ACTIONS as readonly DecisionAction[]).includes(action);
  // A page or a club has no one person to tell.
  const told = action !== "dismiss" && !isShared(item.kind);
  return [EFFECTS[action], told ? "The person is told, with the reason if there is one, but not by whom." : "", closes ? `This closes the open ${openReports === 1 ? "report" : "reports"}.` : ""]
    .filter(Boolean).join(" ");
}
