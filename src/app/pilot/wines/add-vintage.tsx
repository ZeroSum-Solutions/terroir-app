"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { vintageWords, type Vintage, type WinesRead } from "@/domains/pilot/wines/port";
import { recheckAccount } from "@/lib/pilot/page-account";
import { TextField, TickField, type Refused } from "../people/form-parts";
import { maybeDone, useKeyed } from "../people/use-command";
import { focusIsFree } from "../people/use-focus-trail";
import { RefusedAdd } from "./refused-add";
import { readVintage } from "./typed-wine";
import { sendVintage, wineAddress } from "./wines-api";

/**
 * Adds a vintage that the page lacks, and opens it. Nothing here is the reader's own, so it stays on screen while the page asks
 * again who is here: the server refuses a press for anybody else. After a lost answer the fields stay as they were sent, so
 * that "Try again" sends the same thing.
 */
export function AddVintage({ accountId, wineId, vintages, page }: {
  accountId: string; wineId: string; vintages: WinesRead<"wine">["vintages"]; /** Where to come back to after signing in. */ page: string;
}) {
  const id = useId(), router = useRouter();
  const part = useRef<HTMLDivElement>(null), fold = useRef<HTMLDetailsElement>(null), form = useRef<HTMLFormElement>(null);
  const note = useRef<HTMLDivElement>(null), done = useRef<HTMLParagraphElement>(null);
  const hasNonVintage = vintages.some(({ vintage }) => vintage === "non_vintage");
  const { sending, run } = useKeyed(accountId, recheckAccount);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [stuck, setStuck] = useState<Vintage | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // The button that was pressed is switched off or folded away, and the focus with it. Someone who has gone on elsewhere keeps theirs.
  useEffect(() => {
    if (!said && !refused) return;
    // It may have been folded while this was on its way.
    if (refused && fold.current) fold.current.open = true;
    if (focusIsFree() || part.current?.contains(document.activeElement)) (said ? done : note).current?.focus();
  }, [said, refused]);

  function show(wine: { wineId: string; editionId: string | null }, words: string) {
    form.current?.reset();
    if (fold.current) fold.current.open = false;
    setSaid(words);
    router.push(wineAddress(wine), { scroll: false });
  }
  async function send(vintage: Vintage) {
    setRefused(null);
    const sent = await run("add_vintage", { wineId, vintage }, (operationKey) => sendVintage(accountId, operationKey, wineId, vintage));
    if (!sent) return;
    setStuck(maybeDone(sent) ? vintage : null);
    // The page hides what is the last person's own, and finds out who is here now.
    if (!sent.ok && sent.status === 401) recheckAccount();
    if (!sent.ok) return setRefused(sent);
    show(sent.data.wine, sent.data.outcome === "added" ? `${nameOf(vintage)} is on this page now.` : hadWords(vintage));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    if (stuck !== null) return void send(stuck);
    const { vintage, problem: wrong } = readVintage(new FormData(event.currentTarget));
    if (vintage === null) {
      setProblem(wrong ?? (hasNonVintage ? "Give the year on the label." : "Give the year on the label, or say that it has none."));
      return (event.currentTarget.elements.namedItem("year") as HTMLElement | null)?.focus();
    }
    const had = vintages.find((edition) => edition.vintage === vintage);
    if (had) show({ wineId, editionId: had.editionId }, hadWords(vintage)); else void send(vintage);
  }
  const isFixed = sending || stuck !== null;
  return (
    <div ref={part} className="mt-sm">
      {said ? <p ref={done} tabIndex={-1} role="status" className="rounded-md bg-ready-wash px-sm py-xs text-control text-ready-ink outline-none">{said}</p> : null}
      <details ref={fold} className="border-0 pt-0">
        <summary className="min-h-11 w-fit cursor-pointer py-sm text-control font-medium focus-ring">Is your vintage missing?</summary>
        <form ref={form} noValidate onSubmit={submit} aria-busy={sending || undefined} className="grid justify-items-start gap-sm pt-xs"
          onInput={() => { setProblem(null); setRefused(null); setSaid(null); }}>
          <p className="text-control text-ink-soft">Everyone can see it. The page says that a member added it, and never who.</p>
          <div className="w-full">
            <TextField id={id} name="year" problems={{ year: problem }} disabled={isFixed} label="Vintage" hint="The year on the label." inputMode="numeric" maxLength={4} autoComplete="off" />
          </div>
          {hasNonVintage ? null : <TickField id={id} name="nonVintage" problems={{}} disabled={isFixed}>The label says no year, because the wine is non-vintage</TickField>}
          {refused ? <div ref={note} tabIndex={-1} className="grid justify-items-start gap-sm outline-none"><RefusedAdd refused={refused} page={page} /></div> : null}
          <PressButton type="submit" busy={sending}>{sending ? "Adding…" : stuck !== null ? "Try again" : "Add this vintage"}</PressButton>
        </form>
      </details>
    </div>
  );
}

const nameOf = (vintage: Vintage) => vintage === "non_vintage" ? "The non-vintage" : vintageWords(vintage);
const hadWords = (vintage: Vintage) => `${nameOf(vintage)} was on this page already.`;
