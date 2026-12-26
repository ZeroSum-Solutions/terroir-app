"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { bottleIdSchema, ENTRY_SOURCES, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import styles from "./bottles.module.css";
import { ClaimForm, type ClaimEntry } from "./claim-form";
import { earlierWords, entryWords, placeWords, SOURCE_WORDS, stateWords, vintageWords } from "./history-words";
import { Failed, SignedInOnly } from "./signed-in-only";
import { useBottleCommand } from "./use-bottle-command";
import { useBottlePages } from "./use-bottle-pages";

const COLLECTION = "/pilot/collection";
const ToCollection = ({ words }: { words: string }) => <Link href={COLLECTION} onClick={guarded(COLLECTION)} className={SECONDARY_LINK}>{words}</Link>;

/** One of the reader's own bottles and everything that is known of it, from the oldest line to the newest. */
export function BottleHistory({ bottleId }: { bottleId: string | null }) {
  if (bottleId === null || !bottleIdSchema.safeParse(bottleId).success) return <Elsewhere words="Choose a bottle from your collection to see where it has been." />;
  return (
    <SignedInOnly back={`/pilot/bottles?id=${bottleId}`}>
      {(accountId, check) => <History key={`${accountId}:${bottleId}`} accountId={accountId} bottleId={bottleId} check={check} />}
    </SignedInOnly>
  );
}

/** Leaves out what the owner said before when the words that replaced it are here too: they can come on a later page. */
function newest(rows: readonly HistoryEntry[]) {
  const replaced = new Set(rows.flatMap((entry) => (entry.kind === "claim" ? entry.earlier.map(({ entryId }) => entryId) : [])));
  return rows.filter(({ entryId }) => !replaced.has(entryId));
}

const Elsewhere = ({ words }: { words: string }) => (
  <>
    <h1 className="font-serif">Bottle history</h1>
    <p className="mt-md mb-md text-control">{words}</p>
    <ToCollection words="Go to your collection" />
  </>
);

function History({ accountId, bottleId, check }: { accountId: string; bottleId: string; check: number }) {
  const { held, task, problem, read } = useBottlePages({ view: "bottle", id: bottleId }, accountId, check);
  const list = useRef<HTMLOListElement>(null);
  const [from, setFrom] = useState<number | null>(null);
  /** The line that is being changed, "new" for one to add, or null when the form is closed. */
  const [form, setForm] = useState<ClaimEntry | "new" | null>(null);
  const [leaving, setLeaving] = useState<ClaimEntry | null>(null);
  const [said, setSaid] = useState<{ words: string; entryId: string | null } | null>(null);
  const adding = useRef<HTMLButtonElement>(null);
  const back = useBottleCommand(accountId);
  // The button that brought more lines may be gone, so the reader goes on at the first line that it brought.
  useEffect(() => {
    if (from === null || task !== null) return;
    (list.current?.children[from] as HTMLElement | undefined)?.focus({ preventScroll: true });
    queueMicrotask(() => setFrom(null));
  }, [from, task]);

  // Once a new or changed line is on screen, the reader goes on there.
  useEffect(() => {
    if (!said?.entryId || task !== null) return;
    const line = list.current?.querySelector<HTMLElement>(`[data-entry="${said.entryId}"]`);
    if (line) line.focus();
    queueMicrotask(() => setSaid((now) => now && { ...now, entryId: null }));
  }, [said, task]);

  function close() {
    setForm(null);
    // The form had the focus, and it goes.
    queueMicrotask(() => adding.current?.focus());
  }
  async function takeBack(entry: ClaimEntry) {
    const receipt = await back.send({ kind: "take_back_claim", bottleId, entryId: entry.entryId });
    setLeaving(null);
    if (receipt) setSaid({ words: "You took it back. It stays in the history.", entryId: entry.entryId });
    void read("all");
  }

  const refusal = problem?.refused.code;
  if (refusal === "BOTTLES_NOT_FOUND" || refusal === "not_ready" || refusal === "SETUP_ACTOR_DISABLED") return <Elsewhere words={problem?.refused.words ?? ""} />;
  const failed = problem ? <Failed words={problem.refused.words} onRetry={() => void read(problem.task)} /> : null;
  if (held === null) return <><h1 className="mb-md font-serif">Bottle history</h1>{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;
  const { last } = held;
  const rows = newest(held.rows);
  return (
    <>
      <Head bottle={last.bottle} />
      <section aria-labelledby="history" className="mt-xl">
        <h2 id="history" className="font-serif text-subheading font-bold">Where it has been</h2>
        <p className="mt-xs text-control text-ink-soft">The oldest line comes first. What you said about its past has a dashed edge.</p>
        <div className="my-md grid justify-items-start gap-sm">
          <p role="status" className="text-control empty:hidden">{said?.words}</p>
          {back.problem ? <p role="alert" className="rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink">{back.problem.words}</p> : null}
          {form === null ? <PressButton ref={adding} tone="primary" onClick={() => { setSaid(null); setForm("new"); }}>Add what you know</PressButton> : (
            <ClaimForm
              key={form === "new" ? "new" : form.entryId} accountId={accountId} bottleId={bottleId} entry={form === "new" ? null : form}
              onSaved={(entryId) => { setForm(null); setSaid({ words: "Saved.", entryId }); void read("all"); }} onChanged={() => void read("all")} onClose={close}
            />
          )}
        </div>
        <ol ref={list} className="grid gap-sm">
          {rows.map((entry) => <Line key={entry.entryId} entry={entry} onChange={form === null ? setForm : null} onTakeBack={form === null ? setLeaving : null} />)}
        </ol>
        <ActionDialog
          open={leaving !== null} title="Take this back?" description="It stays in the history, crossed out, with the date. You can write a new line later." confirmLabel="Take it back" cancelLabel="Keep it"
          tone="neutral" busy={back.busy} onClose={() => setLeaving(null)} onConfirm={() => { if (leaving) void takeBack(leaving); }}
        />
        <div className="mt-md grid justify-items-start gap-md">
          {failed}
          {last.next !== null && problem?.task !== "more"
            ? <PressButton busy={task === "more"} disabled={task !== null} onClick={() => { setFrom(rows.length); void read("more"); }}>Show later lines</PressButton> : null}
          <ToCollection words="Back to your collection" />
        </div>
      </section>
    </>
  );
}

function Head({ bottle }: { bottle: OwnBottle }) {
  const { wine, place, slot, gone } = bottle;
  return (
    <header>
      <h1 className="wrap-anywhere font-serif">{wine.wineName}</h1>
      <p className="mt-sm text-body-lg">{wine.producerName}, {vintageWords(wine)}</p>
      <p className="mt-md text-control font-semibold">{stateWords(bottle)}</p>
      {gone ? null : <p className="text-control">{slot ? `${placeWords(place)}: ${slot.unitName}, ${slot.slotName}` : placeWords(place)}</p>}
      <p className="text-control text-ink-soft">Only you can see this.</p>
    </header>
  );
}

function Line({ entry, onChange, onTakeBack }: { entry: HistoryEntry; /** Null while a form is open. */ onChange: ((entry: ClaimEntry) => void) | null; onTakeBack: ((entry: ClaimEntry) => void) | null }) {
  const { title, date, details } = entryWords(entry);
  const said = entry.kind === "claim";
  const over = (said && entry.takenBackAt !== null) || ((entry.kind === "pour" || entry.kind === "waste") && entry.undone);
  return (
    <li tabIndex={-1} data-entry={entry.entryId} data-over={over || undefined} className={`${styles.line} ${said ? styles.said : ""} focus-ring`}>
      <p className="text-ledger text-ink-soft">{said ? date : <time dateTime={entry.at}>{date}</time>} · <span data-source>{SOURCE_WORDS[ENTRY_SOURCES[entry.kind]]}</span></p>
      <h3 className={`${styles.title} text-body-lg font-semibold`}>{title}</h3>
      {details.map((words, index) => <p key={index} className="whitespace-pre-line text-control">{words}</p>)}
      {said && entry.earlier.length > 0 ? (
        <details>
          <summary className="text-control focus-ring">What you said before</summary>
          <ul className="grid gap-xs">{entry.earlier.map((before) => <li key={before.entryId} className="whitespace-pre-line text-control text-ink-soft">{earlierWords(before)}</li>)}</ul>
        </details>
      ) : null}
      {said && entry.takenBackAt === null && onChange && onTakeBack ? (
        <div className="mt-xs flex flex-wrap gap-sm">
          <PressButton size="sm" aria-label={`Change: ${title}, ${date}`} onClick={() => onChange(entry)}>Change</PressButton>
          <PressButton size="sm" aria-label={`Take back: ${title}, ${date}`} onClick={() => onTakeBack(entry)}>Take back</PressButton>
        </div>
      ) : null}
    </li>
  );
}
