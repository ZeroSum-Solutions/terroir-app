"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { progressOf, type LearnRead } from "@/domains/pilot/learn/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD, PRIMARY_LINK } from "../../setup/setup-api";
import { goOnHere, LearnProblemCard, lessonHref } from "../learn-parts";
import { dayOf } from "../learn-words";
import { useLearnCommand } from "../use-learn-command";

type Lesson = LearnRead<"lesson">;
type Mine = NonNullable<Lesson["mine"]>;
const DOUBLE_TAP_MS = 400;
/** What came of the last press. */
const SAID = { finish: "Done. It’s in your finished lessons.", unfinish: "This lesson isn’t marked as done any more." };

/** Above a lesson that has a newer version than the one this person finished: what is new since. */
export function ChangedSince({ lesson }: { lesson: Lesson }) {
  const finished = lesson.mine?.finished ?? null;
  if (finished === null || progressOf(lesson.version, finished) !== "changed") return null;
  const since = lesson.changes.filter(({ version }) => version > finished.version);
  return (
    <aside className={CARD} aria-label="Changed since you finished it">
      <p className="text-control font-semibold">This lesson changed after you finished it on {dayOf(finished.at)}.</p>
      <ul className="mt-xs grid gap-xs text-control wrap-anywhere">{since.map(({ version, note }) => <li key={version}><bdi>{note}</bdi></li>)}</ul>
    </aside>
  );
}

/** Below a lesson: marking it done and taking that back, or what a visitor needs for it. `onSaved` gets what the server keeps now. */
export function LessonProgress({ lesson, accountId, onSaved }: { lesson: Lesson; accountId: string | null; onSaved: (finished: Mine["finished"]) => void }) {
  if (accountId === null) {
    return (
      <section className={CARD}>
        <p className="text-control">Sign in to mark this lesson as done. Only you can see what you finished.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href={`/login?next=${encodeURIComponent(lessonHref(lesson.lessonId))}`} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (lesson.mine === null) {
    return (
      <section className={CARD}>
        {/* The answer is the same without a profile and with one that was turned off. The page behind the link tells them apart. */}
        <p className="text-control">You need an active Terroir profile to mark this lesson as done. Only you can see what you finished.</p>
        <Link href="/pilot/people/join" onClick={guarded("/pilot/people/join")} className={`mt-md ${SECONDARY_LINK}`}>Set up or check your profile</Link>
      </section>
    );
  }
  return <Done key={accountId} lesson={lesson} mine={lesson.mine} accountId={accountId} onSaved={onSaved} />;
}

function Done({ lesson: { lessonId, version }, mine: { finished }, accountId, onSaved }: { lesson: Lesson; mine: Mine; accountId: string; onSaved: (finished: Mine["finished"]) => void }) {
  const { send, busy, problem } = useLearnCommand(accountId);
  const [asked, setAsked] = useState<keyof typeof SAID | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const changedAt = useRef(0);
  const progress = progressOf(version, finished);
  /** What was asked for is so. That goes for a newer read too, after an answer that was lost, and no longer after a change on another device. */
  const isSo = asked !== null && progress === (asked === "finish" ? "finished" : "open");
  const said = isSo ? SAID[asked] : null;

  // The button that was pressed is gone, so the reader goes on at what came of it.
  useEffect(() => {
    if (said === null) return;
    changedAt.current = performance.now();
    goOnHere(line.current);
  }, [said]);

  const press = (work: () => Promise<void>) => (event: MouseEvent) => {
    // The second half of a double tap would undo the first. `detail` is 0 for a keyboard or a screen reader.
    if (event.detail === 0 || performance.now() - changedAt.current > DOUBLE_TAP_MS) void work();
  };
  const finish = press(async () => {
    setAsked("finish");
    const sent = await send({ kind: "finish", lessonId, version });
    if (sent?.ok && sent.result.kind === "finish") onSaved(sent.result.finished);
  });
  const unfinish = press(async () => {
    setAsked("unfinish");
    if ((await send({ kind: "unfinish", lessonId }))?.ok) onSaved(null);
  });

  return (
    <section className={`${CARD} grid gap-sm`} aria-label="Your progress">
      {finished === null ? null : (
        <p className="text-control">{progress === "changed" ? `You finished version ${finished.version} on ${dayOf(finished.at)}.` : `You finished this lesson on ${dayOf(finished.at)}.`}</p>
      )}
      <p ref={line} role="status" tabIndex={-1} className="text-control text-ink-soft outline-none empty:hidden">{said}</p>
      {problem && !(isSo && problem.code === "unknown") ? <LearnProblemCard problem={problem} /> : null}
      <div className="flex flex-wrap gap-sm">
        {progress === "finished" ? null : <PressButton tone="primary" busy={busy} onClick={finish}>{progress === "changed" ? "Mark the new version as done" : "Mark as done"}</PressButton>}
        {progress === "open" ? null : <PressButton busy={busy} onClick={unfinish}>Not done yet</PressButton>}
      </div>
    </section>
  );
}
