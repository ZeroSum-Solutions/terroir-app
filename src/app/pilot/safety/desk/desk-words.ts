import {
  CLOSING_ACTIONS, ITEM_KINDS, REASONS, SHARED_KINDS, isUnsigned, type DecisionAction, type ItemKind, type ReportedItem, type SafetyRead,
} from "@/domains/pilot/safety/port";

import { capital, when } from "../safety-words";
import { NEITHER, type Outcome } from "./use-decision";

export * from "./desk-url";

/** The desk in plain words. */
type Row = SafetyRead<"desk">["rows"][number];
type Ruling = SafetyRead<"case">["decisions"][number];

export const sameItem = (one: ReportedItem, other: ReportedItem | undefined) => one.kind === other?.kind && one.id === other.id;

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

/** Why a case has no way to the rest of what its writer wrote. Null where it has one, and where there is nobody to look for. */
export const whyNoWay = ({ item, about, writtenAs }: Told & Pick<SafetyRead<"case">, "writtenAs">): string | null => (about !== null && isUnsigned({ kind: item.kind, asPage: writtenAs !== null, former: false })
  ? "What else they wrote isn’t linked here. If some of it went now, whoever reported this could tell who wrote this." : null);

/** What a moderator can choose. The case names what is open to it, in this order. */
export const ACTION_LABELS: Record<DecisionAction, string> = {
  dismiss: "Take no action", hide: "Hide it", restore: "Bring it back", warn: "Warn the person", suspend: "Suspend the person", lift: "End the suspension",
};
const EFFECTS: Record<Exclude<DecisionAction, "suspend">, string> = {
  dismiss: "What others see stays as it is.",
  hide: "Nobody can see it until a moderator brings it back.",
  restore: "It is no longer hidden.",
  warn: "It changes nothing that others can see.",
  lift: "This ends every suspension of this person, from other cases too. If it took down their open listings, others can see them again.",
};
/** Their lanes still show these to the one person they belong to. A listing isn't among them: its seller reads that it is hidden, and not what it says. */
const KEPT: readonly ItemKind[] = ["member_profile", "wine_review", "event_note"];
/**
 * What comes back of these is what was reported, or the desk shows it: nobody can change the words of one that is written, and the title of a
 * profile's case has the name as it is now. Any other kind can be changed after a report, and some also while they are hidden.
 */
const KNOWN: readonly ItemKind[] = ["member_profile", "post", "comment", "message", "listing_enquiry", "wine_price", "wine_page"];
/** Of a suspension on what readers see without learning who wrote it. Another one may have taken them down. */
const leaves = (telling: string) => `This doesn’t take down their open listings, because that could tell ${telling}.`;
type Told = Pick<SafetyRead<"case">, "item" | "about">;
export function effectOf(action: DecisionAction, { item, about, writtenAs }: Told & Pick<SafetyRead<"case">, "writtenAs">): string {
  if (action === "suspend" && about === null) return `They can’t join again until it ends. If they already have, they can’t post, write or follow. ${leaves("who the person is now")}`;
  if (action === "suspend") {
    const shown = isUnsigned({ kind: item.kind, asPage: writtenAs !== null, former: false }) ? leaves("who wrote this") : "Others don’t see their open listings until then.";
    return `They can’t post, write or follow until it ends. ${shown} They can still read, export their data and leave.`;
  }
  if (action === "hide" && item.kind === "producer_page") return "Nobody but its team can see the page and its posts until a moderator brings it back.";
  if (action === "hide" && item.kind === "club") return "Nobody can see the club or its tastings until a moderator brings it back.";
  if (action === "hide" && item.kind === "listing") return "Nobody can open it until a moderator brings it back. Its seller is told that it is hidden.";
  if (action === "hide" && KEPT.includes(item.kind)) return "Nobody but the person it belongs to can see it until a moderator brings it back.";
  // In Terroir: the copy of their own data that the person can download may still hold it.
  if (action === "hide" && !isShared(item.kind)) return "Nobody can see it in Terroir until a moderator brings it back, not even the person who wrote it.";
  if (action === "restore" && !KNOWN.includes(item.kind)) return `${EFFECTS.restore} It may have been changed since it was reported, and this page shows only what was reported.`;
  return EFFECTS[action];
}

/** Who learns of a decision, and which reports it closes. True of every one of `actions`, so that it is read once. `shown` and `later` count the open reports on the page and the ones after them. */
export function tellsWords({ item, about }: Told, { actions, shown, later }: { /** What can be chosen now. */ actions: readonly DecisionAction[]; shown: number; later: number }): string[] {
  const told = isShared(item.kind) ? "Nobody gets a notice about it."
    : `${about === null ? "This profile is closed. If the person has joined again, they are told" : "The person is told"} what was decided and, if there is one, the rule${actions.includes("dismiss") ? ", unless you take no action" : ""}. They are not told who decided or what you write below.`;
  const stay = actions.filter((action) => !(CLOSING_ACTIONS as readonly DecisionAction[]).includes(action)).map((action) => `“${ACTION_LABELS[action]}”`);
  const closes = shown === 0 ? "" : `Every choice closes the open ${shown === 1 ? "report" : "reports"} above${stay.length > 0 ? `, except ${stay.join(" and ")}` : ""}.`;
  const open = later === 0 ? "" : ` ${later} later ${later === 1 ? "report is" : "reports are"} not shown yet and will stay open.`;
  return [`${told} Whoever reported it can see whether a moderator acted, and nothing more.`, `${closes}${open}`.trim()].filter(Boolean);
}

/**
 * What is still news of the outcomes that one person's decisions had: the ones that were not saved, or may not have been.
 * `open` is the case on the page: two cases can have the same title. What is `closed` to this person gets no title and no link.
 */
export function newsOf<One extends Outcome>(kept: readonly One[], open: ReportedItem | undefined, closed: (item: ReportedItem) => boolean): { one: One; words: string; link: boolean }[] {
  return kept.flatMap((one) => {
    if (one.refused === null) return [];
    const saved = kept.filter(({ on, refused }) => refused === null && sameItem(on.item, one.on.item));
    // The person has seen what came of this one and decided after it.
    if (saved.some(({ on }) => on.seen.decisions > one.on.seen.decisions)) return [];
    // The server takes no two decisions about the same state of a case. So when another one was saved, this one was not.
    const instead = saved.find(({ on }) => on.seen.decisions === one.on.seen.decisions), earlier = instead !== undefined && instead.order > one.order;
    // They did the same again, or it had been done.
    if (instead && (earlier ? instead.decision.action === one.decision.action : JSON.stringify(instead.decision) === JSON.stringify(one.decision))) return [];
    const named = !closed(one.on.item);
    return [{ one, words: unsavedWords(one, open, { settled: instead !== undefined, earlier, named }), link: named && !sameItem(one.on.item, open) }];
  });
}
function unsavedWords({ on, decision, refused, doubted }: Outcome, open: ReportedItem | undefined, { settled, earlier, named }: Record<"settled" | "earlier" | "named", boolean>): string {
  const length = decision.action !== "suspend" ? "" : decision.days === null ? " until a moderator ends it" : ` for ${decision.days} ${decision.days === 1 ? "day" : "days"}`;
  const what = `${ACTION_LABELS[decision.action].toLowerCase()}${length}`, title = named ? `“${caseTitle(on)}”` : "";
  const which = open ? ` about another case${title && `, ${title},`}` : title && ` about ${title}`;
  const about = sameItem(on.item, open) ? "Your earlier decision about this case" : `Your ${earlier ? "earlier " : ""}decision${which}`;
  if (!settled && refused?.code === "unknown") return `${about} got no answer, so it may have been saved: ${what}.${doubted ? ` ${NEITHER}` : ""}`;
  // Why is left out: it was about the moment of the answer, and this can stand for long.
  return `${about} was not saved: ${what}.${!settled && doubted ? " We never got an answer about an earlier one, so that one may have been saved." : ""}`;
}
