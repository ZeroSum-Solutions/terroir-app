"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { PressButton } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, type BottleVintage, type BottlesRefusalCode, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { PILOT_UUID } from "@/lib/pilot/scope-context";

import { useLeaveGuard, useLeaveGuardWithWords, useOnClear } from "../setup/setup-api";
import { BottleLinks } from "./bottle-links";
import { bottlesAddress } from "./bottles-address";
import type { ClaimEntry } from "./claim-check";
import { leaveWords, RISK } from "./form-parts";
import { HistoryDownload } from "./history-download";
import {
  countHistoryCategories,
  HISTORY_FILTER_MIN_ROWS,
  HistoryFilterBar,
  indexHistoryEntries,
  matchHistorySearch,
  selectHistoryEntries,
  type HistoryCategoryFilter,
  type HistoryOrder,
} from "./history-filters";
import { HistoryLine } from "./history-line";
import { newestLines, placeWords, stateWords, vintageWords } from "./history-words";
import { undoOf, undoQuestion, type LineQuestion } from "./line-question";
import type { Refused } from "./bottles-api";
import { Failed, SignedInOnly } from "./signed-in-only";
import { StockPanel, type StockAsked } from "./stock-panel";
import { ToCollection, ToGone } from "./to-collection";
import { useBottleCommand, type BottleAfter } from "./use-bottle-command";
import { useBottlePages } from "./use-bottle-pages";
import { focusIsFree, useGoOn } from "./use-go-on";

/**
 * One of the reader's own bottles and everything that is known of it, from the oldest line to the newest. `tenantId` only names the
 * collection to go back to. Without the bottle nobody knows whose that is, so then the way goes to the reader's own.
 */
export function BottleHistory({ bottleId, tenantId = null }: { bottleId: string | null; tenantId?: string | null }) {
  const from = PILOT_UUID.safeParse(tenantId).data ?? null;
  /** Whether a form is open, so there is something to clear while nobody knows who is here. `cleared` grows each time they do. */
  const [isOpen, setOpen] = useState(false);
  const [cleared, setCleared] = useState(0);
  if (bottleId === null || !bottleIdSchema.safeParse(bottleId).success) return <Elsewhere words="This address doesn’t name a bottle." />;
  return (
    <SignedInOnly title="Bottle history" back={bottlesAddress(from, bottleId)} onClear={isOpen ? () => setCleared((value) => value + 1) : undefined}>
      {(accountId, check, isHeld) => <History key={`${accountId}:${bottleId}`} accountId={accountId} bottleId={bottleId} check={check} isHeld={isHeld} cleared={cleared} onOpen={setOpen} from={from} />}
    </SignedInOnly>
  );
}

/** Refusals after which the bottle on screen can't stand as it is. */
const ABOUT_THE_BOTTLE: ReadonlySet<string> = new Set<BottlesRefusalCode>(["BOTTLES_CHANGED", "BOTTLES_NOT_FOUND", "SETUP_ACTOR_DISABLED"]);

const Elsewhere = ({ words }: { words: string }) => (
  <>
    <h1 className="font-serif">Bottle history</h1>
    <p className="mt-md mb-md text-control">{words}</p>
    <ToCollection words="Go to your collection" from={null} />
  </>
);

function History({ accountId, bottleId, check, isHeld, cleared, onOpen, from }: { accountId: string; bottleId: string; check: number; isHeld: boolean; cleared: number; onOpen: (isOpen: boolean) => void; from: string | null }) {
  const { held, task, problem, read, begun } = useBottlePages({ view: "bottle", id: bottleId }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLOListElement>(null), retry = useRef<HTMLButtonElement>(null), searchRef = useRef<HTMLInputElement>(null);
  const acting = useRef<HTMLButtonElement>(null), adding = useRef<HTMLButtonElement>(null), refused = useRef<HTMLParagraphElement>(null), unsure = useRef<HTMLParagraphElement>(null), told = useRef<HTMLParagraphElement>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<HistoryCategoryFilter>("all");
  const [order, setOrder] = useState<HistoryOrder>("oldest");
  const goOn = useGoOn(list, retry, task !== null, { fallback: searchRef, scrollToNew: order === "newest" });
  const restoreFocus = useRef(false);
  /** What is being recorded of the bottle. */
  const [stock, setStock] = useState<StockAsked | null>(null);
  /** Whether a part of the last one was saved when the rest was refused: finishing takes up to three commands. */
  const [isPart, setPart] = useState(false);
  /** What the person is asked about one line. */
  const [question, setQuestion] = useState<LineQuestion | null>(null);
  /** How the last command ended, and the line where the reader goes on once it is on screen. */
  const [said, setSaid] = useState<{ words: string; entryId: string | null } | null>(null);
  const take = useBottleCommand(accountId), back = useBottleCommand(accountId);
  /** The vintage as the last receipt had it, until a read that began after it or has its line. */
  const [corrected, setCorrected] = useState<{ turn: number; entryId: string; now: BottleVintage } | null>(null);
  /** The lines that this person changed or took back here. The list can still have them as they were. */
  const [spent, setSpent] = useState<readonly string[]>([]);
  const isUnsure = back.problem?.code === "unknown";
  // Its key is only here. The dialog covers the links, so only leaving the page itself has to be held. While the page is hidden the
  // question can't be closed, so then an answer that never came holds nobody: the history says what was saved.
  useLeaveGuard(back.busy || isUnsure && !isHeld);
  /** The last read before a refusal that says something of the bottle itself: it is another one by now, or this person may not see it any more. That stands until a read that began after it. */
  const [doubted, setDoubted] = useState<{ turn: number; refused: Refused } | null>(null);
  const against = doubted !== null && held !== null && held.turn <= doubted.turn ? doubted.refused : null;
  const isBehind = against?.code === "BOTTLES_CHANGED", isBarred = against !== null && !isBehind;
  // The form of what is being sent holds the page itself. It can have been cleared, or be gone with the bottle.
  const staying = useLeaveGuardWithWords(take.busy && (stock === null || held === null || isBarred), leaveWords(true, false));
  function heed(refused: Refused | null) {
    if (refused && ABOUT_THE_BOTTLE.has(refused.code)) setDoubted({ turn: begun(), refused });
  }
  useEffect(() => { if (isBarred && (document.activeElement ?? document.body) === document.body) heading.current?.focus(); }, [isBarred]);

  /** "Try again" goes while the list is read, so the reader waits at the end of it. */
  const beforeRetry = () => ((list.current?.lastElementChild as HTMLElement | null | undefined) ?? heading.current)?.focus({ preventScroll: true });
  // A return to the tab reads again by itself, and then nobody has pressed the button.
  useEffect(() => { if (retry.current !== null && retry.current === document.activeElement) beforeRetry(); }, [check]);
  const rows = useMemo(() => (held ? newestLines(held.rows) : []), [held]);
  const indexed = useMemo(() => indexHistoryEntries(rows), [rows]);
  const totalCounts = useMemo(() => countHistoryCategories(indexed), [indexed]);
  const searchMatched = useMemo(() => matchHistorySearch(indexed, query), [indexed, query]);
  const matchedCounts = useMemo(() => countHistoryCategories(searchMatched), [searchMatched]);
  const visibleRows = useMemo(
    () => selectHistoryEntries(searchMatched, category, order),
    [searchMatched, category, order],
  );
  const hasFilters = query !== "" || category !== "all";
  const hasActiveControls = hasFilters || order !== "oldest";
  const showControls = held !== null && (rows.length >= HISTORY_FILTER_MIN_ROWS || hasActiveControls);
  const categoryOptions = useMemo(() => {
    const options: { id: Exclude<HistoryCategoryFilter, "all">; label: string; count: number }[] = [];
    const hasOver = totalCounts.active < totalCounts.all;
    if (hasOver || category === "active") options.push({ id: "active", label: "Active only", count: matchedCounts.active });
    if (totalCounts.owner > 0 || category === "owner") options.push({ id: "owner", label: "You recorded", count: matchedCounts.owner });
    if (totalCounts.service > 0 || category === "service") options.push({ id: "service", label: "Opening & pours", count: matchedCounts.service });
    if (totalCounts.storage > 0 || category === "storage") options.push({ id: "storage", label: "Storage & moves", count: matchedCounts.storage });
    return options;
  }, [totalCounts, matchedCounts, category]);
  const showCategory = showControls && (categoryOptions.length >= 2 || category !== "all");

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    (searchRef.current ?? heading.current)?.focus();
  }, [query, category, order, showControls]);

  useEffect(() => {
    if (!said?.entryId) return;
    if (task !== null) {
      // The button went with its form, and the new line comes only with this read.
      if (document.activeElement === document.body) told.current?.focus({ preventScroll: true });
      return;
    }
    // After a failed read the list is still the old one, so the line can yet come.
    if (problem !== null) {
      if (document.activeElement === document.body) (acting.current ?? heading.current)?.focus();
      return;
    }
    const line = lineOf(list.current, said.entryId);
    if (focusIsFree(list.current, null) || document.activeElement === told.current) (line ?? acting.current ?? heading.current)?.focus();
    const isLoaded = rows.some((entry) => entry.entryId === said.entryId);
    const isHiddenByFilter = line === null && isLoaded && hasFilters;
    const isLater = line === null && !isLoaded && held !== null && held.last.next !== null;
    queueMicrotask(() => setSaid((now) => now && {
      words: isHiddenByFilter
        ? `${now.words} Clear filters to see it in the list.`
        : isLater
          ? `${now.words} It is further down, with the later lines.`
          : now.words,
      entryId: null,
    }));
  }, [said, task, problem, held, rows, hasFilters]);
  // A refusal closes the question, and the focus goes back to its button, which may be far from the reason or gone.
  useEffect(() => {
    if (!back.problem) return;
    const reason = question === null ? refused.current : unsure.current;
    reason?.focus({ preventScroll: true });
    reason?.scrollIntoView?.({ block: "center" });
  }, [question, back.problem]);
  // What had the focus can go with its line, when that was corrected on another device. The reader goes on at the line that took its place, or at the heading.
  const reading = useRef<{ at: Element; entryId: string | undefined } | null>(null);
  useEffect(() => {
    const was = reading.current;
    if (was === null || was.at.isConnected) return;
    reading.current = null;
    if ((document.activeElement ?? document.body) !== document.body) return;
    const now = held?.rows.find((entry) => entry.kind === "claim" && entry.earlier.some(({ entryId }) => entryId === was.entryId));
    const line = now && list.current?.querySelector<HTMLElement>(`[data-entry="${now.entryId}"]`);
    const fallback = was.entryId === undefined ? searchRef.current : null;
    (line ?? fallback ?? heading.current)?.focus({ preventScroll: true });
  }, [held, showControls, showCategory]);

  /** One question at a time, and nothing more about the one before. */
  function ask(about: { question: LineQuestion } | { stock: StockAsked }) {
    setSaid(null);
    setPart(false);
    reading.current = null;
    for (const command of [take, back]) command.reset();
    if ("stock" in about) setStock(about.stock); else setQuestion(about.question);
  }
  /** What had the focus goes, so the reader goes on at the line that they were on, or at the button that opened the form, or at the first one. */
  function goBackTo(from: HistoryEntry | StockAsked | null) {
    setTimeout(() => {
      // A dialog that was away for an account check gives the focus to what is around the list.
      if (document.activeElement !== document.body && !focusIsFree(list.current, null)) return;
      const place = from === null ? null : "entry" in from ? (from.entry && lineOf(list.current, nowOf(rows, from.entry.entryId)?.entryId)) ?? adding.current : "action" in from ? acting.current?.parentElement?.querySelector<HTMLElement>(`[data-action="${from.action}"]`) : lineOf(list.current, from.entryId);
      (place ?? acting.current ?? heading.current)?.focus();
    });
  }
  function end(isRead: boolean) {
    take.leave(isRead);
    setStock(null);
    if (take.problem?.code === "unknown") void read("all");
    goBackTo(stock);
  }
  function keep({ entry, doubt }: LineQuestion) {
    setQuestion(null);
    if (isUnsure) {
      setSaid({ words: doubt, entryId: null });
      void read("all");
    }
    back.reset();
    goBackTo(entry);
  }
  const settle = (entryId: string) => setSpent((now) => [...now, entryId]);
  async function answer({ entry, command, done, goOnAt }: LineQuestion) {
    const receipt = await back.send(command);
    if (receipt === undefined) return;
    if (receipt) setSaid({ words: done, entryId: goOnAt(receipt) });
    if (receipt && entry.kind === "claim") {
      settle(entry.entryId);
      take.forgetClaim([entry, ...entry.earlier]);
    }
    if (receipt || back.last()?.code !== "unknown") setQuestion(null);
    heed(back.heard());
    void read("all");
  }
  // The form is drawn only beside the list.
  const isOpen = stock !== null && held !== null;
  useEffect(() => { onOpen(isOpen); return () => onOpen(false); }, [onOpen, isOpen]);
  // The page was hidden until then, so nobody has read what the form says.
  useOnClear(cleared, () => end(false));

  const refusal = problem?.refused.code;
  const failed = problem ? (
    <Failed
      retry={retry} words={problem.refused.words}
      onRetry={() => {
        if (problem.task === "more") goOn(); else beforeRetry();
        void read(problem.task);
      }}
    />
  ) : null;
  const bottle = isBarred ? null : held && newestOf(corrected && held.turn <= corrected.turn && !held.rows.some((entry) => entry.entryId === corrected.entryId) ? { ...held.last.bottle, wine: { ...held.last.bottle.wine, ...corrected.now } } : held.last.bottle, [take.after, back.after]);
  // One heading before and after the first answer, so the focus can stay on it.
  const head = (
    <header className={held ? undefined : "mb-md"}>
      <h1 ref={heading} tabIndex={-1} className="wrap-anywhere font-serif focus-ring">{bottle?.wine.wineName ?? "Bottle history"}</h1>
      {bottle ? <Facts bottle={bottle} from={from} /> : null}
    </header>
  );
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") {
    return <>{head}<p role="alert" className="mb-md text-control">{problem?.refused.words}</p>{staying}<ToCollection words="Go to your collection" from={null} /></>;
  }
  if (isBarred) return <>{head}<p role="alert" className="mb-md text-control">{against.words}</p>{failed}{staying}<ToCollection words="Go to your collection" from={null} /></>;
  if (held === null || bottle === null) return <>{head}{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}{staying}</>;
  const clearQuery = () => { restoreFocus.current = true; setQuery(""); };
  const clearFilters = () => { restoreFocus.current = true; setQuery(""); setCategory("all"); };
  const filterPhrase = category === "all" ? "this search" : query.trim() ? "these filters" : "this filter";
  const hasMoreButton = held.last.next !== null && problem?.task !== "more" && refusal !== "BOTTLES_REQUEST_INVALID";
  const emptyFiltered = problem !== null
    ? problem.task === "more"
      ? `No loaded line matches ${filterPhrase}. Try again below to load later lines, or clear filters.`
      : `No loaded line matches ${filterPhrase}. Try again below to refresh, or clear filters.`
    : hasMoreButton
      ? `No loaded line matches ${filterPhrase}. Use “Show later lines” below to check later ones, or clear filters.`
      : `No loaded line matches ${filterPhrase}.`;
  const liveFilterStatus = !hasFilters ? ""
    : visibleRows.length === 0 ? emptyFiltered
    : `Showing ${visibleRows.length} of ${rows.length} loaded ${rows.length === 1 ? "line" : "lines"}`;
  const orderSubtitle = order === "newest"
    ? "The newest line comes first, before any line without a date."
    : "The oldest line comes first, after any line without a date.";

  // While the list is behind, a line can look as if it could still be changed.
  const isSettled = !isOpen && !take.busy && !take.isUnseen && !isBehind;
  const tell = (entry: ClaimEntry | null) => ask({ stock: { action: "claim", bottle, entry } });

  return (
    <>
      {head}
      <StockPanel
        bottle={bottle} sameWine={held.last.sameWine} lineNow={stock?.action === "claim" && stock.entry ? nowOf(rows, stock.entry.entryId) : null} asked={stock} isPart={isPart} isTold={back.problem?.code === "BOTTLES_SERVICE_OFF"} isBehind={isBehind} isRead={task === null && problem === null} hasMore={held.last.next !== null} staying={staying} command={take} first={acting}
        onAsk={(asked) => ask({ stock: asked })} onClose={() => end(true)}
        onDone={(words, { command, entryId, replayed }) => {
          setStock(null);
          setSaid({ words, entryId });
          // The answer to an older try can be older than the page.
          if (command.kind === "correct_year" && !replayed) setCorrected({ turn: begun(), entryId, now: { vintageKind: command.vintageKind, vintageYear: command.vintageYear } });
          if (command.kind === "correct_claim") settle(command.entryId);
          void read("all");
        }}
        onRefused={(isOver, isLater) => {
          if (isOver) setStock(null);
          heed(take.heard());
          setPart(isLater);
          void read("all");
        }}
      />
      <section
        aria-labelledby="history" className="mt-xl"
        onFocus={({ target }) => { reading.current = { at: target, entryId: target.closest<HTMLElement>("[data-entry]")?.dataset.entry }; }}
      >
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">{orderSubtitle}</p>
        {isSettled ? <PressButton ref={adding} className="mt-sm" onClick={() => tell(null)}>Add what you know</PressButton> : null}
        <p aria-live="polite" aria-atomic="true" className="sr-only">{liveFilterStatus}</p>
        <div className="my-md grid justify-items-start gap-sm">
          <p ref={told} tabIndex={-1} role="status" className="text-control focus-ring empty:sr-only">{said?.words}</p>
          {back.problem && question === null ? <p ref={refused} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{back.problem.words}</p> : null}
        </div>
        {showControls ? (
          <HistoryFilterBar
            searchRef={searchRef}
            query={query}
            onQuery={setQuery}
            onClearQuery={clearQuery}
            category={category}
            onCategory={setCategory}
            showCategory={showCategory}
            categoryOptions={categoryOptions}
            totalMatchedCount={searchMatched.length}
            order={order}
            onOrder={setOrder}
          />
        ) : null}
        {liveFilterStatus && visibleRows.length > 0 ? (
          <p aria-hidden="true" className="mb-sm text-body-sm text-ink-soft">{liveFilterStatus}</p>
        ) : null}
        {visibleRows.length > 0 ? (
          <ol ref={list} className="grid gap-sm">
            {visibleRows.map((entry) => {
              // Undo always checks the full chronological list.
              const isSpent = spent.includes(entry.entryId), undo = !isSettled || isSpent || bottle.state.version !== held.last.bottle.state.version ? null : undoOf(entry, bottle, rows, held.last.next === null);
              return <HistoryLine key={entry.entryId} entry={entry} onUndo={undo && (() => ask({ question: undoQuestion(entry, undo, bottle) }))} onChange={isSettled && !isSpent && entry.kind === "claim" && entry.takenBackAt === null ? () => tell(entry) : null} />;
            })}
          </ol>
        ) : hasFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
            <p className="text-control text-ink-soft">{emptyFiltered}</p>
            <PressButton size="sm" onClick={clearFilters}>{category === "all" ? "Clear search" : "Clear filters"}</PressButton>
          </div>
        ) : (
          <ol ref={list} className="grid gap-sm" />
        )}
        <div className="mt-md grid justify-items-start gap-md">
          {failed}
          {hasMoreButton
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show later lines</PressButton> : null}
          <HistoryDownload accountId={accountId} bottleId={bottleId} />
          {bottle.gone ? <ToGone from={from} /> : null}
          <ToCollection words="Back to your collection" from={from} />
        </div>
      </section>
      <ActionDialog
        open={question !== null && !isHeld} title={question?.title ?? ""} description={question?.description ?? ""} confirmLabel={isUnsure ? "Send again" : question?.yes ?? ""} cancelLabel={isUnsure ? "Close" : question?.no}
        tone="neutral" busy={back.busy} onClose={() => { if (question) keep(question); }} onConfirm={() => { if (question) void answer(question); }}
      >
        {back.problem ? <p ref={unsure} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{back.problem.words}</p> : null}
      </ActionDialog>
    </>
  );
}

/** The bottle as the newest receipt has it, when the list is older or couldn't be read. Only a sealed bottle has a slot. */
const newestOf = (read: OwnBottle, receipts: readonly (BottleAfter | null)[]) => receipts.reduce<OwnBottle>((now, after) =>
  (after !== null && after.state.version > now.state.version ? { ...now, ...after, slot: null } : now), read);

/** What the owner said, as the page has it now, whatever it said when `entryId` was read. */
const nowOf = (rows: readonly HistoryEntry[], entryId: string) =>
  rows.findLast((entry): entry is ClaimEntry => entry.kind === "claim" && (entry.entryId === entryId || entry.earlier.some((before) => before.entryId === entryId))) ?? null;
const lineOf = (list: HTMLElement | null, entryId: string | undefined) => list?.querySelector<HTMLElement>(`[data-entry="${entryId}"]`) ?? null;

function Facts({ bottle, from }: { bottle: OwnBottle; from: string | null }) {
  const { bottleId, wine, place, slot, gone } = bottle;
  return (
    <>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <BottleLinks bottle={bottle} from={from} />
      <p className="text-control text-ink-soft">Only you can see this.</p>
      {/* The collection has the end of it beside two bottles of one wine. */}
      <p className="text-control wrap-anywhere text-ink-soft">Bottle ID {bottleId}</p>
    </>
  );
}
