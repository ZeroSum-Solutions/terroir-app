"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { PRODUCER_WORDS_MAX, type ProducerRead } from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RISK_NOTICE } from "../people/form-parts";
import { SaidLine } from "../people/use-me";
import { focusIsFree } from "../safety/free-focus";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { CARD, INPUT, useOnClear } from "../setup/setup-api";
import { MANAGE, manageHref, ROLE_WORDS } from "./producer-words";
import { tidyWords, type Refused } from "./producers-api";
import { useProducerCommand } from "./use-producer-command";
import { useSaid } from "./use-said";
import { WayOn } from "./way-on";

type Props = {
  page: ProducerRead<"page">["page"]; me: NonNullable<ProducerRead<"page">["me"]>; accountId: string;
  /** Grows each time that the person asks to drop what they typed on the page. */ cleared: number;
  /** Something between this person and the page has changed. */ onChanged: () => void;
};

/** What this person can do for the page: run it, answer an invitation, wait for a moderator, or claim it. */
export function ReaderPart({ page, me, accountId, cleared, onChanged }: Props) {
  const { send, busy, problem, reset } = useProducerCommand(accountId);
  const { said, say, unsay } = useSaid();
  const { claimId } = me;
  /** The claim that the problem is about. It can be an older one than the one that waits. */
  const about = problem?.command.kind === "withdraw_claim" ? problem.command.claimId : null;
  const last = useRef(claimId);
  // The next claim that waits is another one, wherever it was sent from. What was said stays only when its own claim is the one that has just gone.
  useEffect(() => {
    const before = last.current;
    last.current = claimId;
    if (before !== claimId && before !== about) reset();
  }, [claimId, about, reset]);
  async function takeBack() {
    if (claimId !== null && await send({ kind: "withdraw_claim", pageId: page.pageId, claimId })) say("You took your claim back.");
    // Also after a refusal: a moderator may have answered it meanwhile.
    onChanged();
  }
  return (
    <>
      {/* Above whatever this person can do now, or a claim that a moderator ended would look as if it had been taken back. */}
      {problem ? (
        <div className="grid justify-items-start gap-sm">
          <SheetProblem>
            {claimId === null ? "Your claim doesn’t wait any more. “Your producers” shows what became of it."
              : about !== claimId ? "That claim doesn’t wait any more. You sent a newer one since, and it waits for a moderator." : problem.words}
          </SheetProblem>
          {claimId !== null ? null : <YoursLink />}
        </div>
      ) : null}
      {me.role !== null ? <Part title="Your team" words={`You are ${ROLE_WORDS[me.role].a} of this page.`} href={manageHref(page.pageId)} link="Open the team page" />
        : me.invitedAs !== null ? <Part title="You’re invited" words={`This page’s team asks you to join as ${ROLE_WORDS[me.invitedAs].a}.`} href={MANAGE} link="Answer the invitation" />
          : <Claim page={page} waits={claimId !== null} accountId={accountId} cleared={cleared} said={said} taking={busy !== null} onTakeBack={takeBack} onOpen={() => { unsay(); reset(); }} onChanged={onChanged} />}
    </>
  );
}

function Part({ title, words, href, link }: { title: string; words: string; href: string; link: string }) {
  return (
    <section className={`${CARD} grid justify-items-start gap-md`}>
      <div>
        <h2 className="font-serif text-subheading">{title}</h2>
        <p className="mt-xs text-control text-ink-soft">{words}</p>
      </div>
      <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>{link}</Link>
    </section>
  );
}

function Claim({ page, waits, accountId, cleared, said, taking, onTakeBack, onOpen, onChanged }: Omit<Props, "me"> & {
  waits: boolean; said: ReturnType<typeof useSaid>["said"]; /** The claim is being taken back. */ taking: boolean; onTakeBack: () => void; onOpen: () => void;
}) {
  const { send, busy, problem, reset } = useProducerCommand(accountId);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<Outcome | null>(null);
  const [statement, setStatement] = useState("");
  useOnClear(cleared, () => setStatement(""));
  // The button that opened the sheet goes once the claim waits, so the person goes on at the title above it.
  const heading = useRef<HTMLHeadingElement>(null), waited = useRef(waits);
  useEffect(() => {
    if (waited.current !== waits && focusIsFree(null, heading.current)) heading.current?.focus({ preventScroll: true });
    waited.current = waits;
  }, [waits]);
  // An open sheet stays: it has the answer to what was sent from it.
  if (page.claimed && !open) return null;

  function close() {
    // Somebody else may run the page by now, or a claim without an answer may have arrived after all.
    if (sent || problem) onChanged();
    if (sent === "done") setStatement("");
    setSent(null);
    setOpen(false);
    reset();
  }

  return (
    <section aria-labelledby="producer-claim" className={`${CARD} grid justify-items-start gap-md`}>
      <h2 id="producer-claim" ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">{waits ? "Your claim" : "Do you work here?"}</h2>
      <SaidLine said={said} />
      {waits ? (
        <>
          <p className="text-control text-ink-soft">It waits for a moderator. Until one says yes, you can’t change the page, and only moderators see that you asked.</p>
          <div className="flex flex-wrap gap-xs">
            <PressButton busy={taking} onClick={onTakeBack}>Take it back</PressButton>
            <YoursLink />
          </div>
        </>
      ) : (
        <>
          <p className="text-control text-ink-soft">Claim this page to look after its words and its team. A moderator decides.</p>
          <PressButton onClick={() => { onOpen(); setOpen(true); }}>Claim this page</PressButton>
        </>
      )}
      {open ? (
        <ClaimSheet
          name={page.name} sent={sent} statement={statement} onType={setStatement} busy={busy !== null} problem={problem} onClose={close}
          onSend={async (words) => { setSent((await send({ kind: "claim", pageId: page.pageId, statement: words }))?.outcome ?? null); }}
        />
      ) : null}
    </section>
  );
}

/** Where the answer to a claim stands. */
const YoursLink = () => <Link href={MANAGE} onClick={guarded(MANAGE)} className={SECONDARY_LINK}>Your producers</Link>;

type Outcome = "done" | "unchanged";
/** `unchanged`: a claim that waits was there already, sent from another tab for example, and the new words went nowhere. */
const ANSWERS: Record<Outcome, [title: string, words: string]> = {
  done: ["Claim sent", "A moderator will look at it. You find the answer under “Your producers”."],
  unchanged: ["Nothing new was sent", "You already have a claim on this page that waits for a moderator. To say it in other words, take that one back first."],
};

function ClaimSheet({ name, sent, statement, onType, busy, problem, onClose, onSend }: {
  name: string; sent: Outcome | null; statement: string; onType: (text: string) => void; busy: boolean; problem: Refused | null; onClose: () => void; onSend: (words: string) => void;
}) {
  const [missing, setMissing] = useState(0);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const words = tidyWords(statement);
    setMissing(words === null ? missing + 1 : 0);
    if (words === null) event.currentTarget.querySelector("textarea")?.focus();
    else onSend(words);
  }
  return (
    <SafetySheet title={sent ? ANSWERS[sent][0] : "Claim this page"} notice={missing ? `missing ${missing}` : problem?.words ?? null} busy={busy} onClose={onClose}>
      {sent ? (
        <>
          <p>{ANSWERS[sent][1]}</p>
          <div className="flex flex-wrap gap-xs"><PressButton onClick={onClose}>Close</PressButton><YoursLink /></div>
        </>
      ) : (
        <form noValidate onSubmit={submit} className="grid gap-md">
          <ul className="grid list-disc gap-xs pl-md text-control text-ink-soft">
            <li>Only moderators read what you write here.</li>
            <li>Readers never see who is on the team of a page.</li>
            <li>This is a test. Nobody checks papers yet.</li>
          </ul>
          <div>
            <label htmlFor="claim-statement" className="text-control font-semibold wrap-anywhere">How do you work with {name}?</label>
            <textarea
              id="claim-statement" rows={4} maxLength={PRODUCER_WORDS_MAX} value={statement} disabled={busy} className={`${INPUT} py-sm`}
              aria-invalid={missing > 0 || undefined} aria-describedby={missing ? "claim-missing" : undefined}
              onChange={(event) => { onType(event.target.value); setMissing(0); }}
            />
            {missing ? <p id="claim-missing" role="alert" className={`mt-xs ${RISK_NOTICE}`}>Say how you work there first.</p> : null}
          </div>
          {problem ? <><SheetProblem>{problem.words}</SheetProblem><WayOn code={problem.code} /></> : null}
          <div className="flex flex-wrap gap-xs">
            <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Sending…" : "Send claim"}</PressButton>
            <PressButton disabled={busy} onClick={onClose}>Not now</PressButton>
          </div>
        </form>
      )}
    </SafetySheet>
  );
}
