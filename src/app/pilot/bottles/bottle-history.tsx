"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { useOnClear } from "../setup/setup-api";
import { ClaimForm, DOUBT } from "./claim-form";
import { HistoryLine } from "./history-line";
import { placeWords, stateWords, vintageWords } from "./history-words";
import { Failed, SignedInOnly } from "./signed-in-only";
import { useBottleCommand } from "./use-bottle-command";
import { useBottlePages } from "./use-bottle-pages";
import { focusIsFree, useGoOn } from "./use-go-on";

const COLLECTION = "/pilot/collection";
const ToCollection = ({ words }: { words: string }) => <Link href={COLLECTION} onClick={guarded(COLLECTION)} className={SECONDARY_LINK}>{words}</Link>;

/** One of the reader's own bottles and everything that is known of it, from the oldest line to the newest. */
export function BottleHistory({ bottleId }: { bottleId: string | null }) {
  /** Whether a form is open, so there is something to clear while nobody knows who is here. `cleared` grows each time they do. */
  const [isOpen, setOpen] = useState(false);
  const [cleared, setCleared] = useState(0);
  if (bottleId === null || !bottleIdSchema.safeParse(bottleId).success) return <Elsewhere words="This address doesn’t name a bottle." />;
  return (
    <SignedInOnly title="Bottle history" back={`/pilot/bottles?id=${bottleId}`} onClear={isOpen ? () => setCleared((value) => value + 1) : undefined}>
      {(accountId, check) => <History key={`${accountId}:${bottleId}`} accountId={accountId} bottleId={bottleId} check={check} cleared={cleared} onOpen={setOpen} />}
    </SignedInOnly>
  );
}

const Elsewhere = ({ words }: { words: string }) => (
  <>
    <h1 className="font-serif">Bottle history</h1>
    <p className="mt-md mb-md text-control">{words}</p>
    <ToCollection words="Go to your collection" />
  </>
);

/** Leaves out what the owner said before when the words that replaced it are here too: they can come on a later page. */
function newest(rows: readonly HistoryEntry[]) {
  const replaced = new Set(rows.flatMap((entry) => (entry.kind === "claim" ? entry.earlier.map(({ entryId }) => entryId) : [])));
  return rows.filter(({ entryId }) => !replaced.has(entryId));
}

function History({ accountId, bottleId, check, cleared, onOpen }: { accountId: string; bottleId: string; check: number; cleared: number; onOpen: (isOpen: boolean) => void }) {
  const { held, task, problem, read } = useBottlePages({ view: "bottle", id: bottleId }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLOListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const adding = useRef<HTMLButtonElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  const [isAdding, setAdding] = useState(false);
  /** How the last form ended, and the line where the reader goes on once it is on screen. */
  const [said, setSaid] = useState<{ words: string; entryId: string | null } | null>(null);
  const save = useBottleCommand(accountId);
  /** Also when the form went before its answer came. */
  const doubt = !isAdding && save.problem?.code === "unknown" ? DOUBT : null;

  /** "Try again" goes while the list is read, so the reader waits at the end of it. */
  const beforeRetry = () => ((list.current?.lastElementChild as HTMLElement | null | undefined) ?? heading.current)?.focus({ preventScroll: true });
  // A return to the tab reads again by itself, and then nobody has pressed the button.
  useEffect(() => { if (retry.current !== null && retry.current === document.activeElement) beforeRetry(); }, [check]);
  useEffect(() => {
    if (!said?.entryId || task !== null) return;
    // After a failed read the list is still the old one, so the line can yet come.
    if (problem !== null) {
      if (document.activeElement === document.body) adding.current?.focus();
      return;
    }
    const line = lineOf(list.current, said.entryId);
    if (focusIsFree(list.current)) (line ?? adding.current)?.focus();
    const isLater = line === null && held !== null && held.last.next !== null;
    queueMicrotask(() => setSaid((now) => now && { words: isLater ? `${now.words} It is further down, with the later lines.` : now.words, entryId: null }));
  }, [said, task, problem, held]);

  function add() {
    setSaid(null);
    save.reset();
    setAdding(true);
  }
  function close() {
    setAdding(false);
    if (save.problem?.code === "unknown") void read("all");
    // What had the focus goes.
    setTimeout(() => { if (document.activeElement === document.body) adding.current?.focus(); });
  }
  // The form is drawn only beside the list.
  const isOpen = isAdding && held !== null;
  useEffect(() => { onOpen(isOpen); return () => onOpen(false); }, [onOpen, isOpen]);
  useOnClear(cleared, close);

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
  // One heading before and after the first answer, so the focus can stay on it.
  const head = (
    <header className={held ? undefined : "mb-md"}>
      <h1 ref={heading} tabIndex={-1} className="wrap-anywhere font-serif focus-ring">{held?.last.bottle.wine.wineName ?? "Bottle history"}</h1>
      {held ? <Facts bottle={held.last.bottle} /> : null}
    </header>
  );
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") {
    return <>{head}<p role="alert" className="mb-md text-control">{problem?.refused.words}</p><ToCollection words="Go to your collection" /></>;
  }
  if (held === null) return <>{head}{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;
  const rows = newest(held.rows);
  return (
    <>
      {head}
      <section aria-labelledby="history" className="mt-xl">
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">The oldest line comes first, after any line without a date. What you said about its past has a dashed edge.</p>
        <div className="my-md grid justify-items-start gap-sm">
          <p role="status" className="text-control empty:hidden">{said?.words ?? doubt}</p>
          {isAdding ? (
            <ClaimForm
              bottleId={bottleId} command={save} onSaved={(words, entryId) => { setAdding(false); setSaid({ words, entryId }); void read("all"); }}
              onChanged={() => void read("all")} onClose={close}
            />
          ) : <PressButton ref={adding} tone="primary" onClick={add}>Add what you know</PressButton>}
        </div>
        <ol ref={list} className="grid gap-sm">
          {rows.map((entry) => <HistoryLine key={entry.entryId} entry={entry} />)}
        </ol>
        <div className="mt-md grid justify-items-start gap-md">
          {failed}
          {held.last.next !== null && problem?.task !== "more"
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show later lines</PressButton> : null}
          <ToCollection words="Back to your collection" />
        </div>
      </section>
    </>
  );
}

const lineOf = (list: HTMLElement | null, entryId: string) => list?.querySelector<HTMLElement>(`[data-entry="${entryId}"]`) ?? null;

function Facts({ bottle }: { bottle: OwnBottle }) {
  const { wine, place, slot, gone } = bottle;
  return (
    <>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <p className="text-control text-ink-soft">Only you can see this.</p>
    </>
  );
}
