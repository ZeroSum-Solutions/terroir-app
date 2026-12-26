import {
  CLOSING_ACTIONS, ITEM_KINDS, REASONS, SHARED_KINDS, type DecisionAction, type ItemKind, type ReportedItem, type SafetyRead,
} from "@/domains/pilot/safety/port";

import { capital, when } from "../safety-words";

/** The desk in plain words. */
type Row = SafetyRead<"desk">["rows"][number];
type Ruling = SafetyRead<"case">["decisions"][number];

export const DESK = "/pilot/safety/desk";
export const caseUrl = ({ kind, id }: ReportedItem) => `${DESK}?${new URLSearchParams({ kind, id })}`;

const isShared = (kind: ItemKind) => (SHARED_KINDS as readonly ItemKind[]).includes(kind);

/** "Post by Ana Test", and for what belongs to nobody in particular "Club". The name stands between marks that keep its direction to itself. */
export function caseTitle({ item, about }: Pick<Row, "item" | "about">): string {
  const kind = capital(ITEM_KINDS[item.kind]);
  if (isShared(item.kind)) return kind;
  // The person may be back with a new profile. The desk is not told.
  if (about === null) return item.kind === "member_profile" ? "Closed profile" : `${kind} from a closed profile`;
  return `${kind} ${item.kind === "member_profile" ? "of" : "by"} \u2068${about.displayName}\u2069`;
}

/** "Hate, 2 times. Spam or a scam." */
export const reasonsWords = (reasons: Row["reasons"]) => reasons.map(({ reason, count }) => `${REASONS[reason]}${count > 1 ? `, ${count} times` : ""}.`).join(" ");

export const STATE: Record<Row["itemState"], string> = { visible: "It is not hidden.", hidden: "It is hidden now.", deleted: "It has been deleted." };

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

/** What a moderator can choose. The case names what is open to it, in this order. */
export const ACTION_LABELS: Record<DecisionAction, string> = {
  dismiss: "Take no action", hide: "Hide it", restore: "Bring it back", warn: "Warn the person", suspend: "Suspend the person", lift: "End the suspension",
};
const EFFECTS: Record<DecisionAction, string> = {
  dismiss: "Nothing changes.",
  hide: "Nobody else can see it until a moderator brings it back.",
  restore: "It is no longer hidden.",
  warn: "It changes nothing that others can see.",
  suspend: "They can’t post, write or follow until it ends. They can still read, export their data and leave.",
  lift: "This ends every suspension of this person, from other cases too.",
};
type Told = Pick<SafetyRead<"case">, "item" | "about" | "openReports" | "actions">;
export const effectOf = (action: DecisionAction, { about }: Pick<Told, "about">) => (action === "suspend" && about === null ? "They can’t join again until it ends. If they already have, they can’t post, write or follow." : EFFECTS[action]);

/** Who learns of a decision, and which reports it closes. True of every choice, so that it is read once. `shown` and `later` count the open reports on the page and the ones after them. */
export function tellsWords({ item, about, openReports, actions }: Told, { shown, later }: { shown: number; later: number }): string[] {
  const told = isShared(item.kind) ? "Nobody gets a notice about it."
    : `${about === null ? "This profile is closed. If the person has joined again, they are told" : "The person is told"} what was decided and for which rule${openReports > 0 ? ", unless you take no action" : ""}. They are not told who decided or what you write below.`;
  const stay = actions.filter((action) => !(CLOSING_ACTIONS as readonly DecisionAction[]).includes(action)).map((action) => `“${ACTION_LABELS[action]}”`);
  const closes = shown === 0 ? "" : `Every choice closes the open ${shown === 1 ? "report" : "reports"} above${stay.length > 0 ? `, except ${stay.join(" and ")}` : ""}.`;
  const open = later === 0 ? "" : ` ${later} later ${later === 1 ? "report is" : "reports are"} not shown yet and will stay open.`;
  return [`${told} Whoever reported it can see whether a moderator acted, and nothing more.`, `${closes}${open}`.trim()].filter(Boolean);
}
