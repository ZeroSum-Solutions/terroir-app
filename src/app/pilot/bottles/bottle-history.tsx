"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, type BottleVintage, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { useOnClear } from "../setup/setup-api";
import { ClaimForm, DOUBT, REFUSED, RISK, type ClaimEntry } from "./claim-form";
import { HistoryLine } from "./history-line";
import { newestLines, placeWords, stateWords, vintageWords } from "./history-words";
import { takeBackQuestion, undoOf, undoQuestion, type LineQuestion } from "./line-question";
import { whyItStays } from "./out-check";
import { OUT_DOUBT, OUT_REFUSED, OutForm } from "./out-form";
import { RecordsDownload } from "./records-download";
import { Failed, SignedInOnly } from "./signed-in-only";
import { stockActions } from "./stock-check";
import { StockPanel, type StockAsked } from "./stock-panel";
import { ToCollection } from "./to-collection";
import { useBottleCommand } from "./use-bottle-command";
import { useBottlePages } from "./use-bottle-pages";
import { focusIsFree, useGoOn } from "./use-go-on";
import { isSame } from "./year-check";
import { YEAR_DOUBT, YEAR_REFUSED, YearForm, type YearCommand } from "./year-form";

const ALL = "/pilot/bottles";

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

/** A form that isn't about a line. */
type Asked = "new" | "year" | "out";
/** What the owner said, as the list has it now, whatever it said when `entryId` was read. */
const nowOf = (rows: readonly HistoryEntry[], entryId: string): ClaimEntry | null =>
  rows.findLast((entry): entry is ClaimEntry => entry.kind === "claim" && (entry.entryId === entryId || entry.earlier.some((before) => before.entryId === entryId))) ?? null;

function History({ accountId, bottleId, check, cleared, onOpen }: { accountId: string; bottleId: string; check: number; cleared: number; onOpen: (isOpen: boolean) => void }) {
  const { held, task, problem, read, now } = useBottlePages({ view: "bottle", id: bottleId }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLOListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const adding = useRef<HTMLButtonElement>(null), acting = useRef<HTMLButtonElement>(null), correcting = useRef<HTMLButtonElement>(null), leaving = useRef<HTMLButtonElement>(null), refused = useRef<HTMLParagraphElement>(null), unsure = useRef<HTMLParagraphElement>(null);
  const goOn = useGoOn(list, retry, task !== null);
  /** The line that is being changed, "new" for one to add, "year" for the vintage, "out" for taking the bottle out, or null when none of these forms is open. */
  const [form, setForm] = useState<ClaimEntry | Asked | null>(null);
  /** A vintage that was corrected after `held` was read. It is on screen at once, also when nothing newer can be read. */
  const [corrected, setCorrected] = useState<{ vintage: BottleVintage; held: typeof held } | null>(null);
  /** What is being recorded of the bottle itself. */
  const [stock, setStock] = useState<StockAsked | null>(null);
  /** Whether a part of the last one was saved when the rest was refused: finishing takes up to three commands. */
  const [isPart, setPart] = useState(false);
  /** What the person is asked about one line. */
  const [question, setQuestion] = useState<LineQuestion | null>(null);
  /** How the last question ended, and the line where the reader goes on once it is on screen. */
  const [said, setSaid] = useState<{ words: string; entryId: string | null } | null>(null);
  const save = useBottleCommand(accountId), back = useBottleCommand(accountId), take = useBottleCommand(accountId), year = useBottleCommand(accountId), out = useBottleCommand(accountId);
  const isUnsure = back.problem?.code === "unknown";
  /** Also when the form went before its answer came. */
  const doubt = form !== null ? null : save.problem?.code === "unknown" ? DOUBT : year.problem?.code === "unknown" ? YEAR_DOUBT : out.problem?.code === "unknown" ? OUT_DOUBT : null;
  /** With what it was about: something else can be on screen, or can have been saved since. */
  const missed = ([[save, REFUSED], [year, YEAR_REFUSED], [out, OUT_REFUSED]] as const).flatMap(([command, what]) => (command.missed ? [`${what} ${command.missed.words}`] : []));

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
  // A refusal closes the question, and the focus goes back to its button, which may be far from the reason or gone.
  useEffect(() => {
    if (!back.problem) return;
    const reason = question === null ? refused.current : unsure.current;
    reason?.focus({ preventScroll: true });
    reason?.scrollIntoView?.({ block: "center" });
  }, [question, back.problem]);

  /** One question at a time, and nothing more about the one before. */
  function ask(about: { form: ClaimEntry | Asked } | { question: LineQuestion } | { stock: StockAsked }) {
    setSaid(null);
    for (const command of [save, back, take, year, out]) command.reset();
    if ("form" in about) setForm(about.form); else if ("stock" in about) setStock(about.stock); else setQuestion(about.question);
  }
  /** What had the focus goes, so the reader goes on at the line that they were on. */
  function goBackTo(entry: HistoryEntry | Asked | "stock" | null) {
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      ((entry && typeof entry === "object" ? lineOf(list.current, entry.entryId) : entry === "stock" ? acting.current : entry === "year" ? correcting.current : entry === "out" ? leaving.current : null) ?? adding.current)?.focus();
    });
  }
  const close = () => end(true);
  function end(isRead: boolean) {
    for (const command of [save, take, year, out]) command.leave(isRead);
    setForm(null);
    setStock(null);
    if ([save, take, year, out].some((command) => command.problem?.code === "unknown")) void read("all");
    goBackTo(stock ? "stock" : form);
  }
  function keep({ entry, doubt: words }: LineQuestion) {
    setQuestion(null);
    if (isUnsure) {
      setSaid({ words, entryId: null });
      void read("all");
    }
    back.reset();
    goBackTo(entry);
  }
  async function answer({ command, done, goOnAt }: LineQuestion) {
    const receipt = await back.send(command);
    if (receipt) setSaid({ words: done, entryId: goOnAt(receipt) });
    if (receipt || !back.isUnknown()) setQuestion(null);
    void read("all");
  }
  // A form is drawn only beside the list.
  const isOpen = (form !== null || stock !== null) && held !== null;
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
  const bottle = held && newestOf(corrected?.held === held ? { ...held.last.bottle, wine: { ...held.last.bottle.wine, ...corrected.vintage } } : held.last.bottle, [take.after, back.after, out.after]);
  // One heading before and after the first answer, so the focus can stay on it.
  const head = (
    <header className={held ? undefined : "mb-md"}>
      <h1 ref={heading} tabIndex={-1} className="wrap-anywhere font-serif focus-ring">{bottle?.wine.wineName ?? "Bottle history"}</h1>
      {bottle ? <Facts bottle={bottle}>{isOpen ? null : <PressButton ref={correcting} size="sm" onClick={() => ask({ form: "year" })}>Correct the vintage</PressButton>}</Facts> : null}
    </header>
  );
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") {
    return <>{head}<p role="alert" className="mb-md text-control">{problem?.refused.words}</p><ToCollection words="Go to your collection" /></>;
  }
  if (held === null || bottle === null) return <>{head}{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;
  /** Closes only its own form: the answer to an older one can come while another is open. */
  const savedIn = (own: "claim" | "year" | "out" | "stock") => (words: string, entryId: string) => {
    if (own === "stock") setStock(null); else setForm((now) => ((now === "year" || now === "out" ? now : "claim") === own ? null : now));
    setSaid({ words, entryId });
    void read("all");
  };
  function onCorrected(words: string, entryId: string, news: YearCommand | null) {
    const read = now();
    if (news) setCorrected((before) => {
      const shown = before?.held === read ? before.vintage : read?.last.bottle.wine;
      // The page can have read a newer one while the answer was on its way.
      return shown && isSame(shown, news.seen) ? { vintage: { vintageKind: news.vintageKind, vintageYear: news.vintageYear }, held: read } : before;
    });
    savedIn("year")(words, entryId);
  }
  const onChanged = () => void read("all");
  const rows = newestLines(held.rows);
  return (
    <>
      {head}
      {form === "year" ? <div className="mt-md"><YearForm bottle={bottle} sameWine={held.last.sameWine} command={year} onSaved={onCorrected} onRefused={onChanged} onClose={close} /></div> : null}
      {form === "out" ? <div className="mt-md"><OutForm bottle={bottle} command={out} onSaved={savedIn("out")} onRefused={onChanged} onClose={close} /></div> : null}
      <StockPanel
        bottle={bottle} asked={stock} isPart={isPart} isLocked={form !== null} isTold={back.problem?.code === "BOTTLES_SERVICE_OFF"} command={take} first={acting}
        onAsk={(asked) => ask({ stock: asked })} onClose={close} onDone={savedIn("stock")} onRefused={(isOver, isLater) => { if (isOver) setStock(null); setPart(isLater); onChanged(); }}
      >
        {whyItStays(bottle) === null ? <PressButton ref={leaving} onClick={() => ask({ form: "out" })}>Take it out of your collection</PressButton> : null}
      </StockPanel>
      <section aria-labelledby="history" className="mt-xl">
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">The oldest line comes first, after any line without a date. What you said about its past has a dashed edge.</p>
        <div className="my-md grid justify-items-start gap-sm">
          <p role="status" className="text-control empty:hidden">{said?.words ?? doubt}</p>
          {back.problem && question === null ? <p ref={refused} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{back.problem.words}</p> : null}
          {missed.map((words) => <p key={words} role="alert" className={RISK}>{words}</p>)}
          {stock !== null || form === "year" || form === "out" ? null : form === null ? <PressButton ref={adding} tone={stockActions(bottle).length > 0 ? "secondary" : "primary"} onClick={() => ask({ form: "new" })}>Add what you know</PressButton> : (
            <ClaimForm
              key={form === "new" ? "new" : form.entryId} bottleId={bottleId} entry={form === "new" ? null : form} now={form === "new" ? null : nowOf(held.rows, form.entryId)} command={save}
              onSaved={savedIn("claim")} onChanged={onChanged} onClose={close}
            />
          )}
        </div>
        <ol ref={list} className="grid gap-sm">
          {rows.map((entry) => {
            // While the list is behind, a line can look as if it wasn't undone yet.
            const undo = isOpen || bottle.state.version !== held.last.bottle.state.version ? null : undoOf(entry, bottle);
            return (
              <HistoryLine
                key={entry.entryId} entry={entry} onChange={isOpen ? null : (line) => ask({ form: line })} onTakeBack={isOpen ? null : (line) => ask({ question: takeBackQuestion(line, bottleId) })}
                onUndo={undo && (() => ask({ question: undoQuestion(entry, undo, bottle) }))}
              />
            );
          })}
        </ol>
        <ActionDialog
          open={question !== null} title={question?.title ?? ""} description={question?.description ?? ""} confirmLabel={isUnsure ? "Send again" : question?.yes ?? ""} cancelLabel={isUnsure ? "Close" : question?.no}
          tone="neutral" busy={back.busy} onClose={() => { if (question) keep(question); }} onConfirm={() => { if (question) void answer(question); }}
        >
          {back.problem ? <p ref={unsure} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{back.problem.words}</p> : null}
        </ActionDialog>
        <div className="mt-md grid justify-items-start gap-md empty:hidden">
          {failed}
          {held.last.next !== null && problem?.task !== "more"
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { goOn(); void read("more"); }}>Show later lines</PressButton> : null}
        </div>
      </section>
      <section aria-labelledby="copy" className="my-xl">
        <h2 id="copy" className="mb-md font-serif text-subheading font-bold">Take a copy</h2>
        <RecordsDownload accountId={accountId} bottleId={bottleId} />
        <Link href={ALL} onClick={guarded(ALL)} className={`mt-md ${SECONDARY_LINK}`}>Bottles that left, and a copy of all your bottles</Link>
      </section>
      <ToCollection words="Back to your collection" />
    </>
  );
}

/** The bottle as the newest receipt has it, when the list is older or couldn't be read. One that was opened, finished or taken out has left its slot. */
const newestOf = (read: OwnBottle, receipts: readonly (Pick<OwnBottle, "state" | "gone"> | null)[]) => receipts.reduce<OwnBottle>((now, after) =>
  (after !== null && after.state.version > now.state.version ? { ...now, ...after, slot: after.state.status === now.state.status && !after.gone ? now.slot : null } : now), read);

const lineOf = (list: HTMLElement | null, entryId: string) => list?.querySelector<HTMLElement>(`[data-entry="${entryId}"]`) ?? null;

function Facts({ bottle, children }: { bottle: OwnBottle; /** What can be done with its vintage. */ children: ReactNode }) {
  const { wine, place, slot, gone } = bottle;
  return (
    <>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <div className="mt-xs empty:hidden">{children}</div>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <p className="text-control text-ink-soft">Only you can see this.</p>
    </>
  );
}
