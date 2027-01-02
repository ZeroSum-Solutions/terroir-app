"use client";

import { useContext, useId, useLayoutEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import { HISTORY_MAX } from "@/domains/pilot/market/port";

import { Moved } from "../safety/settled-press";
import { useFocusKept } from "./focus";
import type { HistoryLine, HistoryLines } from "./history-lines";
import { inOrder } from "./listing-check";
import { Failed } from "./market-answers";
import { BesideLink, bottlePage, pastLine, RISK_NOTICE } from "./market-parts";
import { historyWords } from "./market-words";

/**
 * Which lines of the bottle's private history the listing shows. None is ticked for the seller. Each stands here as its readers get it.
 * A save that names a line that was corrected or taken back since is refused. Such a line has no box any more, but it counts as ticked
 * until the seller leaves it out: nothing is dropped without them. While the history isn't there, no ticked line has a box. While it is old,
 * a line without a box may also be one that was written down later, so only a history that was just read says why it has none.
 */
export function HistoryFields({ bottleId, lines: { body: lines, problem: unread, isReading, read }, ticked, problem, disabled, onTick }: {
  bottleId: string; lines: HistoryLines; ticked: string[]; problem: string | undefined; disabled: boolean; onTick: (ids: string[]) => void;
}) {
  const id = useId(), place = useRef<HTMLFieldSetElement>(null), { length } = ticked;
  const there = ticked.filter((one) => lines?.some((line) => line.id === one)), gone = length - there.length, them = gone === 1 ? "it" : "them";
  const where = lines ? "among these" : "shown", unseen = gone === 0 ? "" : gone === 1 ? ` One line that is ticked isn’t ${where}.` : ` ${gone} lines that are ticked aren’t ${where}.`;
  const notice = gone === 0 || !lines || unread ? null : isReading ? unseen.trim() : `${gone === 1 ? "A line that is ticked has" : `${gone} lines that are ticked have`} been corrected or taken back since. Leave ${them} out, then tick what you want to show now.`;
  // The lines come after the rest of the form, and can be others after each return. What a finger may be about to press is then somewhere else.
  const moved = useContext(Moved), look = lines || unread ? JSON.stringify([lines?.map((line) => line.id), notice, unread?.code, unread && unseen, problem]) : null;
  useLayoutEffect(() => { if (look !== null) moved(); }, [moved, look]);
  useFocusKept(place);
  return (
    <fieldset ref={place} tabIndex={-1} aria-describedby={`${id}-hint`} className="min-w-0 focus-ring">
      <legend className="font-serif text-subheading font-bold">What you show of its history</legend>
      <p id={`${id}-hint`} className="text-control text-ink-soft">
        Tick {lines && lines.length > HISTORY_MAX ? `up to ${HISTORY_MAX} lines` : "the lines"} that every member may read. They get each one as it stands here, and nothing else of the history. If you correct a line or take it back later, the listing keeps the old words until you change it.
      </p>
      <div className="mt-sm grid justify-items-start gap-sm">
        {unread ? <Failed words={`${unread.words}${lines ? " What you see below may be old." : ""}${unseen}`} onRetry={() => void read()} /> : null}
        {lines === null && !unread ? <p role="status" className="text-control text-ink-soft">Loading the history of this bottle…{unseen}</p> : null}
        <p role="status" className="text-control font-semibold empty:hidden">{notice}</p>
        {notice || (unread && unseen) ? <PressButton disabled={disabled} onClick={() => onTick(there)}>Leave {them} out</PressButton> : null}
        {problem ? <p id={`${id}-problem`} className={RISK_NOTICE}>{problem}</p> : null}
        {lines && lines.length > 0 ? (
          <ul className="grid w-full gap-sm">
            {lines.map((line) => (
              <li key={line.id}>
                <Line
                  line={line} isTicked={ticked.includes(line.id)} problemId={problem ? `${id}-problem` : undefined} disabled={disabled}
                  onTurn={(isOn) => onTick(isOn ? inOrder([...ticked, line.id]) : ticked.filter((one) => one !== line.id))}
                />
              </li>
            ))}
          </ul>
        ) : null}
        <BesideLink href={bottlePage(bottleId)}>Write down more of its history</BesideLink>
      </div>
    </fieldset>
  );
}

function Line({ line: { id: entryId, copy }, isTicked, problemId, disabled, onTurn }: {
  line: HistoryLine; isTicked: boolean; problemId: string | undefined; disabled: boolean; onTurn: (isOn: boolean) => void;
}) {
  const id = useId(), { said, title, date, who, details } = historyWords(copy);
  return (
    <div className={pastLine(said)}>
      <label className="flex min-h-11 items-start gap-sm">
        {/* The margin above it: what is wrong stands over the first box, and is on the screen when that box gets the focus. */}
        <input
          type="checkbox" name="historyIds" value={entryId} checked={isTicked} disabled={disabled} onChange={({ target }) => onTurn(target.checked)} className="mt-xs size-5 shrink-0 scroll-mt-32 focus-ring"
          aria-labelledby={`${id}-title ${id}-when`} aria-describedby={[...details.map((_, line) => `${id}-${line}`), problemId].filter(Boolean).join(" ") || undefined} aria-invalid={problemId ? true : undefined}
        />
        <span className="grid min-w-0">
          <span id={`${id}-when`} className="text-body-sm text-ink-soft">{date} · {who}</span>
          <span id={`${id}-title`} className="text-body-lg font-semibold">{title}</span>
        </span>
      </label>
      {/* Not in the label: long words have a button of their own. They start where the title does. */}
      {details.map((words, line) => <div key={line} className="pl-xl"><WrittenText id={`${id}-${line}`} text={words} className="whitespace-pre-line wrap-anywhere text-control" /></div>)}
    </div>
  );
}
