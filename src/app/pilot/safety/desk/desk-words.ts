import { ITEM_KINDS, REASONS, SHARED_KINDS, type ItemKind, type ReportedItem, type SafetyRead } from "@/domains/pilot/safety/port";

import { when } from "../safety-words";

/** The desk in plain words. */
type Row = SafetyRead<"desk">["rows"][number];
type Ruling = SafetyRead<"case">["decisions"][number];

export const DESK = "/pilot/safety/desk";
export const caseUrl = ({ kind, id }: ReportedItem) => `${DESK}?${new URLSearchParams({ kind, id })}`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Post by Ana Test", and for what belongs to nobody in particular "Club". */
export function caseTitle({ item, about }: Pick<Row, "item" | "about">): string {
  const kind = capital(ITEM_KINDS[item.kind]);
  if ((SHARED_KINDS as readonly ItemKind[]).includes(item.kind)) return kind;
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
