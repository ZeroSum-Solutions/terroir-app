"use client";

import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { PRODUCER_WORDS_MAX, type ProducerCommand } from "@/domains/pilot/producers/port";
import { RISK_NOTICE } from "../people/form-parts";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { INPUT } from "../setup/setup-api";
import { PersonName, Statement, type ClaimRow } from "./producer-words";
import { tidyWords } from "./producers-api";
import { useProducerCommand } from "./use-producer-command";

type Props = {
  opened: ClaimRow; /** As the list has it now. Null once it is on another list, or on none. */ now: ClaimRow | null; accountId: string;
  /** The reason that is being written, which outlives the sheet. */ note: string; onNote: (text: string) => void;
  /** The list may be old. */ onStale: () => void; onClose: () => void; onDone: (text: string) => void;
};

function Gone({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <SafetySheet title="This claim has moved on" onClose={onClose}>
      <p className="wrap-anywhere">The claim on {name} was decided, the person took it back, or its team ended. “Running” and “Past” show what became of it.</p>
      <div><PressButton onClick={onClose}>Close</PressButton></div>
    </SafetySheet>
  );
}

/** A moderator's reason. Every decision needs one, and it stays for good. */
function useNote(id: string, { note, onNote }: Pick<Props, "note" | "onNote">, busy: boolean) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [missing, setMissing] = useState(0);
  /** The reason as it is sent, or null after it has said that there is none. */
  function read(): string | null {
    const words = tidyWords(note);
    setMissing(words === null ? missing + 1 : 0);
    if (words === null) field.current?.focus();
    return words;
  }
  const drawn = (
    <div>
      <label htmlFor={id} className="text-control font-semibold">Why?</label>
      <p id={`${id}-hint`} className="text-control text-ink-soft">Only moderators read this. It can’t be changed later.</p>
      <textarea
        ref={field} id={id} rows={3} maxLength={PRODUCER_WORDS_MAX} value={note} disabled={busy} className={`${INPUT} py-sm`}
        aria-invalid={missing > 0 || undefined} aria-describedby={`${id}-hint${missing ? ` ${id}-missing` : ""}`}
        onChange={(event) => { onNote(event.target.value); setMissing(0); }}
      />
      {missing ? <p id={`${id}-missing`} role="alert" className={`mt-xs ${RISK_NOTICE}`}>Write your reason first.</p> : null}
    </div>
  );
  return { read, drawn, missing };
}

/** Yes or no to a claim that waits. */
export function DecideSheet({ opened, now, accountId, onStale, onClose, onDone, ...kept }: Props) {
  const { claimId, page, person, hidden, statement, othersWaiting, claimsMade } = now ?? opened;
  const { send, busy, problem } = useProducerCommand(accountId);
  const { read, drawn, missing } = useNote("claim-note", kept, busy !== null);
  const accepting = busy?.kind === "decide_claim" && busy.accept;
  /** Why a yes can't be given now. A yes closes every other claim on the page, so it needs a look at each of them, which this sheet covers. */
  const never = [
    hidden ? "A moderator hid this page. You can only say yes once it is restored." : null,
    person.state === "member" ? null : "This person can’t run a page now. You can decline the claim, or leave it until they can.",
    claimsMade === opened.claimsMade && problem?.code !== "PRODUCER_STALE" ? null : "Another claim on this page came in after you opened this one. Read it in the list before you say yes. Your reason stays here meanwhile.",
  ].filter((why) => why !== null);
  async function decide(accept: boolean) {
    const note = read();
    if (note === null) return;
    if (await send({ kind: "decide_claim", claimId, accept, note, claimsSeen: opened.claimsMade })) onDone(accept ? `You accepted the claim. ${page.name} has a team now.` : "You declined the claim.");
    else onStale();
  }
  if (now === null && busy === null) return <Gone name={page.name} onClose={onClose} />;
  return (
    // A press right after something on the sheet has changed does nothing.
    <SafetySheet title="Decide this claim" notice={`${missing} ${problem?.words} ${never.join(" ")} ${othersWaiting}`} busy={busy !== null} onClose={onClose}>
      <p className="wrap-anywhere"><PersonName person={person} /> wants to run <b className="font-semibold">{page.name}</b>.</p>
      <Statement text={statement} />
      {never.length > 0 ? never.map((why) => <p key={why}>{why}</p>) : (
        <ul className="grid list-disc gap-xs pl-md text-control text-ink-soft">
          <li>A yes makes this person the page’s first manager, at once.</li>
          {othersWaiting > 0 ? <li>A yes also closes {othersWaiting === 1 ? "the other claim that waits" : `the ${othersWaiting} other claims that wait`} for this page. Read {othersWaiting === 1 ? "it" : "them"} first.</li> : null}
          <li>After a no, the same person can claim the page again.</li>
        </ul>
      )}
      {drawn}
      {problem ? <SheetProblem>{problem.code === "PRODUCER_STALE" ? "Nothing was saved: another claim came in." : problem.words}</SheetProblem> : null}
      <div className="flex flex-wrap gap-xs">
        {never.length > 0 ? null : <PressButton tone="primary" busy={accepting} disabled={busy !== null} onClick={() => decide(true)}>{accepting ? "Accepting…" : "Accept"}</PressButton>}
        <PressButton busy={busy !== null && !accepting} disabled={busy !== null} onClick={() => decide(false)}>Decline</PressButton>
        <PressButton disabled={busy !== null} onClick={onClose}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}

type Why = "false" | "ended";
const WHY: Record<Why, string> = {
  false: "The claim was false. Nobody sees any more what this team wrote as the page. Its photos on the page go, and the page gets its earlier words back.",
  ended: "The claim was true, but somebody took the team over, or no manager can act. What the team wrote stays.",
};

/** Ends a team that runs a page, or finds that a claim was false, also after its team ended. */
export function EndSheet({ opened, now, accountId, onStale, onClose, onDone, ...kept }: Props) {
  const { claimId, page, person, hidden } = now ?? opened;
  const { send, busy, problem } = useProducerCommand(accountId);
  const { read, drawn, missing } = useNote("end-note", kept, busy !== null);
  const over = opened.state === "ended";
  const [why, setWhy] = useState<Why | null>(over ? "false" : null);
  const [unsaid, setUnsaid] = useState(0);
  const choices = useRef<HTMLFieldSetElement>(null);
  async function end() {
    if (why === null) {
      setUnsaid(unsaid + 1);
      choices.current?.querySelector("input")?.focus();
      return;
    }
    const note = read();
    if (note === null) return;
    const command: ProducerCommand = { kind: "end_team", claimId, falseClaim: why === "false", note };
    const result = await send(command);
    if (!result) onStale();
    else if (result.outcome === "unchanged") onDone("This was already decided. Your choice and your reason were not saved. Look under “Past”.");
    else onDone(why === "false" ? "You took away what this team wrote." : `The team of ${page.name} has ended.`);
  }
  if (now?.state !== opened.state && busy === null) return <Gone name={page.name} onClose={onClose} />;
  return (
    <SafetySheet title={over ? "Was this claim false?" : "End this team?"} notice={`${missing} ${unsaid} ${problem?.words} ${hidden}`} busy={busy !== null} onClose={onClose}>
      <p className="wrap-anywhere">The claim of <PersonName person={person} /> on <b className="font-semibold">{page.name}</b>.</p>
      {over ? <p>Its team has ended. If the claim was false, nobody sees any more what that team wrote as the page. Words and photos of that team that are still on the page go too, and its earlier words come back. This also happens while another team runs the page. That team stays.</p> : (
        <fieldset ref={choices} disabled={busy !== null} aria-describedby={unsaid ? "end-unsaid" : undefined}>
          <legend className="text-control font-semibold">What is wrong?</legend>
          {(Object.keys(WHY) as Why[]).map((one) => (
            <label key={one} className="flex min-h-11 items-start gap-sm py-xs text-control">
              <input type="radio" name="why" checked={why === one} onChange={() => { setWhy(one); setUnsaid(0); }} className="mt-0.5 size-5 shrink-0 focus-ring" />
              <span>{WHY[one]}</span>
            </label>
          ))}
          {unsaid ? <p id="end-unsaid" role="alert" className={`mt-xs ${RISK_NOTICE}`}>Choose what is wrong first.</p> : null}
        </fieldset>
      )}
      <p className="text-control text-ink-soft">{over ? "This can’t be undone." : `Everybody on the team loses their place, and the page can be claimed again${hidden ? " once it is restored" : ""}. This can’t be undone.`}</p>
      {drawn}
      {problem ? <SheetProblem>{problem.words}</SheetProblem> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton tone="danger" busy={busy !== null} onClick={end}>{over ? "Take it away" : "End the team"}</PressButton>
        <PressButton disabled={busy !== null} onClick={onClose}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}
