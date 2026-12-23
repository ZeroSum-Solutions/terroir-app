import type { CountProposalView, ProposalView } from "@/domains/agents";
import { carryCountItems, loadCountProposals } from "../count/variance-review";
import { loadOpened, sameId, type OpenedState } from "./opened-proposal";
import { loadProposals, type ProposalLoad, type VenueSelection } from "./today-api";
import type { CountProposalItem } from "./today-inbox";
import { LIST_LIMIT } from "./today-summary";

export type LoadedToday = {
  kind: "loaded";
  scope: VenueSelection;
  proposals: ProposalView[];
  countStatus: "loaded" | "unavailable";
  countProposals: CountProposalItem[];
  /** The last refresh failed, so this is the list from before it. */
  stale?: boolean;
  /** A list came back full, so older items may exist. */
  partial: boolean;
  /** Set when a link named one that isn't in the lists, so it was read on its own. */
  opened?: OpenedState;
};

export type TodayLoad = Exclude<ProposalLoad, { kind: "loaded" }> | LoadedToday;

function combineTodayLoad(
  receiving: ProposalLoad,
  counts: Awaited<ReturnType<typeof loadCountProposals>>,
): TodayLoad {
  if (receiving.kind !== "loaded") return receiving;
  if (counts.kind === "signed-out" || counts.kind === "denied") return counts;
  const countsOk = counts.kind === "loaded"
    && counts.scope.businessId === receiving.scope.businessId
    && counts.scope.venueId === receiving.scope.venueId;
  return {
    kind: "loaded",
    scope: receiving.scope,
    proposals: receiving.proposals,
    countStatus: countsOk ? "loaded" : "unavailable",
    countProposals: countsOk ? counts.proposals : [],
    partial: receiving.proposals.length >= LIST_LIMIT || (countsOk && counts.proposals.length >= LIST_LIMIT),
  };
}

/** Amounts already opened stay with their count through a refresh. Its decision is always as `next` says. */
export function keepOpenedItems(shown: readonly CountProposalItem[], next: readonly CountProposalItem[]): CountProposalItem[] {
  const known = new Map(shown.map((item) => [item.id, item]));
  return next.map((item) => carryCountItems(known.get(item.id), item));
}

/**
 * A refresh that fails keeps the cards already shown, because a reason may be half typed in one.
 * A lost sign-in or lost access is an answer, so it still replaces the list.
 */
export function keepShownCards(shown: TodayLoad | null, next: TodayLoad): TodayLoad {
  if (shown?.kind !== "loaded") return next;
  if (next.kind === "unavailable") {
    return shown.proposals.length + shown.countProposals.length > 0 ? { ...shown, stale: true } : next;
  }
  if (next.kind !== "loaded" || !sameVenue(shown.scope, next.scope)) return next;
  const counts = next.countStatus === "loaded" ? next.countProposals : merged(shown.countProposals, next.countProposals);
  const partial = next.partial || (next.countStatus !== "loaded" && shown.partial);
  const kept = { ...next, partial, countProposals: keepOpenedItems(shown.countProposals, counts) };
  const { opened } = next;
  // Refused is an answer about this one, so a card kept from before goes, whatever else couldn't load.
  if (opened?.state === "refused") return { ...kept, countProposals: kept.countProposals.filter((item) => !sameId(item.id, opened.id)) };
  return next.opened?.state === "unavailable" ? keepOpened(shown, kept, next.opened.id) : kept;
}

/** The counts shown before, with any that were read since put in their place. */
function merged(shown: readonly CountProposalItem[], read: readonly CountProposalItem[]): CountProposalItem[] {
  return [...read, ...shown.filter((item) => !read.some((next) => next.id === item.id))];
}

/** The opened one couldn't be read again, so its card stays as it was rather than vanish under a half-typed reason. */
function keepOpened(shown: LoadedToday, next: LoadedToday, id: string): LoadedToday {
  const receipt = shown.proposals.find((item) => sameId(item.id, id));
  const count = shown.countProposals.find((item) => sameId(item.id, id));
  return {
    ...next,
    proposals: receipt ? [...next.proposals, receipt] : next.proposals,
    countProposals: count ? merged([count], next.countProposals) : next.countProposals,
  };
}

/** The list with one receipt as a decision left it. */
export const withReceipt = (load: LoadedToday, next: ProposalView): LoadedToday => (
  { ...load, proposals: load.proposals.map((item) => (item.id === next.id ? next : item)) });

/** The list with one count as a decision left it. Amounts already opened stay. */
export const withCount = (load: LoadedToday, next: CountProposalItem): LoadedToday => (
  { ...load, countProposals: load.countProposals.map((item) => (item.id === next.id ? carryCountItems(item, next) : item)) });

/** What a single read made of the list. `moved`: it differs from what was listed, in its decision or in who may undo it. */
export type TakenRead = { load: LoadedToday; moved: boolean };

const moved = (from: ProposalView | CountProposalItem, to: ProposalView | CountProposalItem) => (
  from.status !== to.status || from.undoState !== to.undoState || from.undoEligible !== to.undoEligible || from.canUndo !== to.canUndo);

/**
 * One receipt read on its own. `asked` is the row that was on screen when the read began: once that row has been
 * replaced, by a decision or a refresh, this answer is the older one and is dropped.
 */
export function takeReceiptRead(load: LoadedToday | null, read: ProposalView, asked: ProposalView): TakenRead | null {
  if (!load || read.id !== asked.id || !load.proposals.includes(asked)) return null;
  return { load: withReceipt(load, read), moved: moved(asked, read) };
}

/**
 * One count read on its own. Its amounts never change, so they are always kept. Its decision counts only while the
 * row it was `asked` about is still the one listed. A search asks for amounts alone and names no row.
 */
export function takeCountRead(load: LoadedToday | null, read: CountProposalView, asked?: CountProposalItem): TakenRead | null {
  const row = load?.countProposals.find((item) => item.id === read.id);
  if (!load || !row) return null;
  const next = row === asked ? carryCountItems(row, read) : carryCountItems(read, row);
  return { load: { ...load, countProposals: load.countProposals.map((item) => (item === row ? next : item)) }, moved: moved(row, next) };
}

/** Adds the one a link named when neither list holds it. */
async function withOpened(load: TodayLoad, openedId: string | undefined, signal: AbortSignal): Promise<TodayLoad> {
  if (!openedId || load.kind !== "loaded") return load;
  if ([...load.proposals, ...load.countProposals].some((item) => sameId(item.id, openedId))) return load;
  const read = await loadOpened(load.scope, openedId, signal);
  if (read.kind === "signed-out") return read;
  if (read.kind !== "loaded") return { ...load, opened: { id: openedId, state: read.kind } };
  const { proposal } = read, opened: OpenedState = { id: openedId, state: "read" };
  return proposal.kind === "count.commit"
    ? { ...load, opened, countProposals: [...load.countProposals, proposal] }
    : { ...load, opened, proposals: [...load.proposals, proposal] };
}

export async function loadToday(selection: VenueSelection | undefined, openedId: string | undefined, signal: AbortSignal): Promise<TodayLoad> {
  if (selection) {
    const [receiving, counts] = await Promise.all([
      loadProposals(selection, signal),
      loadCountProposals(selection, signal),
    ]);
    return withOpened(combineTodayLoad(receiving, counts), openedId, signal);
  }
  const receiving = await loadProposals(undefined, signal);
  if (receiving.kind !== "loaded") return receiving;
  const counts = await loadCountProposals(receiving.scope, signal);
  return withOpened(combineTodayLoad(receiving, counts), openedId, signal);
}

export function sameVenue(a: VenueSelection, b: { businessId?: string; venueId?: string }): boolean {
  return typeof b.businessId === "string"
    && typeof b.venueId === "string"
    && a.businessId.toLowerCase() === b.businessId.toLowerCase()
    && a.venueId.toLowerCase() === b.venueId.toLowerCase();
}
