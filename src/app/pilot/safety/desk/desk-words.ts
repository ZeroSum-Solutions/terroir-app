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
export const EFFECTS: Record<DecisionAction, string> = {
  dismiss: "Nothing changes.",
  hide: "Nobody else can see it until a moderator brings it back.",
  restore: "People can see it again.",
  warn: "Nothing is hidden.",
  suspend: "They can’t post, write or follow until it ends. They can still read, export their data and leave.",
  lift: "This ends every suspension of this person, from other cases too.",
};
/** What is true of every choice, so that it is read once. A page or a club has no one person to tell. */
export function tellsWords({ item, openReports, actions }: Pick<SafetyRead<"case">, "item" | "openReports" | "actions">): string {
  const told = isShared(item.kind) ? "Nobody is told about a decision here."
    : `${openReports > 0 ? "Unless you take no action, the person" : "The person"} is told what was decided and for which rule, but not who decided or what you write below.`;
  if (openReports === 0) return told;
  const stay = actions.filter((action) => !(CLOSING_ACTIONS as readonly DecisionAction[]).includes(action)).map((action) => `“${ACTION_LABELS[action]}”`);
  return `${told} Every choice closes the open ${openReports === 1 ? "report" : "reports"}${stay.length > 0 ? `, except ${stay.join(" and ")}` : ""}.`;
}
