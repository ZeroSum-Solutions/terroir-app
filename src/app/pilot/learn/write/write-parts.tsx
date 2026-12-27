"use client";

import { useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { LearnProblemCard } from "../learn-parts";
import { mayBeSaved, useLearnCommand } from "../use-learn-command";

/** In place of a person's own work on a lesson while the server can't say who is here. */
export const HELD = { removed: "We don’t know yet if the lesson was removed." } as const;
/** The lines of it that count now, or null. */
export const heldLines = (...lines: (string | false | null)[]) => (lines.some(Boolean) ? lines.map((line) => (line ? <p key={line}>{line}</p> : null)) : null);

/** For a press that can't be taken back: it asks once more, in the same place. `about` is the id of the words that say which one, for one of several. */
export function AskFirst({ label, question, yes, no, about, busy = false, onYes }: { label: string; question: string; yes: string; no: string; about?: string; busy?: boolean; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  const back = useRef(false);
  const id = useId();
  if (!asking) {
    return <PressButton className="justify-self-start" aria-describedby={about} disabled={busy} ref={(button) => { if (back.current) { back.current = false; button?.focus(); } }} onClick={() => setAsking(true)}>{label}</PressButton>;
  }
  return (
    <div role="group" aria-labelledby={id} aria-describedby={about} className="grid w-full gap-sm">
      <p id={id} className="text-control">{question}</p>
      <div className="flex flex-wrap gap-sm">
        <PressButton ref={focusOnce} aria-describedby={id} disabled={busy} onClick={() => { back.current = true; setAsking(false); }}>{no}</PressButton>
        <PressButton tone="danger" busy={busy} onClick={onYes}>{yes}</PressButton>
      </div>
    </div>
  );
}
const focusOnce = (button: HTMLButtonElement | null) => button?.focus();

/** `unsure`: no clear answer came. */
export type RemovalStep = "asked" | "removed" | "unsure";
/** Takes a lesson away from everyone. Its words are gone after that, also for its author. */
export function RemoveLesson({ lessonId, accountId, about, onStep }: { lessonId: string; accountId: string; about?: string; onStep: (step: RemovalStep) => void }) {
  const { send, busy, problem } = useLearnCommand(accountId);
  async function remove() {
    onStep("asked");
    const sent = await send({ kind: "remove", lessonId });
    if (sent && (sent.ok || mayBeSaved(sent))) onStep(sent.ok ? "removed" : "unsure");
  }
  return (
    <div className="grid w-full gap-sm">
      <AskFirst label="Remove this lesson" question="Remove this lesson for everyone? Its words are deleted for good. You can’t undo this." yes="Remove for good" no="Keep it" about={about} busy={busy}
        onYes={() => void remove()} />
      {problem ? <LearnProblemCard problem={problem} /> : null}
    </div>
  );
}
