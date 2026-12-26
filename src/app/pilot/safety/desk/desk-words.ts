import { ITEM_KINDS, REASONS, SHARED_KINDS, type ItemKind, type ReportedItem, type SafetyRead } from "@/domains/pilot/safety/port";

import { capital, when } from "../safety-words";

/** The desk in plain words. */
type Row = SafetyRead<"desk">["rows"][number];
type Ruling = SafetyRead<"case">["decisions"][number];

export const DESK = "/pilot/safety/desk";
/** The two lists. A case keeps the one it was opened from in its address, for the way back. */
export type DeskState = "open" | "decided";
export const deskUrl = (state: DeskState) => (state === "open" ? DESK : `${DESK}?state=${state}`);
export const caseUrl = ({ kind, id }: ReportedItem, from: DeskState) => `${DESK}?${new URLSearchParams({ kind, id, ...(from === "open" ? {} : { state: from }) })}`;

/** "Post by Ana Test", and for what belongs to nobody in particular "Club". The name stands between marks that keep its direction to itself. */
export function caseTitle({ item, about }: Pick<Row, "item" | "about">): string {
  const kind = capital(ITEM_KINDS[item.kind]);
  if ((SHARED_KINDS as readonly ItemKind[]).includes(item.kind)) return kind;
  // The person may be back with a new profile. The desk is not told.
  if (about === null) return item.kind === "member_profile" ? "Closed profile" : `${kind} from a closed profile`;
  return `${kind} ${item.kind === "member_profile" ? "of" : "by"} \u2068${about.displayName}\u2069`;
}

/** "Hate, 2 times. Spam or a scam." */
export const reasonsWords = (reasons: Row["reasons"]) => reasons.map(({ reason, count }) => `${REASONS[reason]}${count > 1 ? `, ${count} times` : ""}.`).join(" ");

/** The open list is in the order of its first times, and the decided one is not. */
export const reportsWords = ({ openReports, firstAt, lastAt }: Pick<Row, "openReports" | "firstAt" | "lastAt">) => (openReports === 0 ? `Last reported ${when(lastAt)}.`
  : openReports === 1 ? `1 open report, from ${when(firstAt)}.` : `${openReports} open reports, the oldest from ${when(firstAt)}.`);

export const STATE: Record<Row["itemState"], string> = { visible: "It is not hidden.", hidden: "It is hidden now.", deleted: "It has been deleted." };

export const howLong = (until: string | null) => (until === null ? "until a moderator ends it" : `until ${when(until)}`);
/** More than one can run. The person is suspended until the last of them ends. */
export function runningWords(running: Pick<Ruling, "until">[]): string {
  const last = running.some(({ until }) => until === null) ? null : running.map(({ until }) => until!).reduce((one, other) => (Date.parse(one) > Date.parse(other) ? one : other));
  return `This person is suspended ${howLong(last)}.`;
}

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
