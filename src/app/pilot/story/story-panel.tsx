"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StoryCommand, StoryEntry, Watch } from "@/domains/pilot/story/port";

import { focusIsFree } from "../safety/free-focus";
import type { WinePanelProps } from "../shell/wine-panels";
import { sheetClosed, useShownVintage } from "./open-sheet";
import { StoryEntryView } from "./story-entry";
import { readAfter, sendStory } from "./story-api";
import styles from "./story.module.css";
import { useSeen } from "./use-seen";
import { entryKey, useStory } from "./use-story";
import { useWatch } from "./use-watch";
import { WatchBar } from "./watch-bar";

/** The page around the panel says these itself, once: the age question, a wine that is gone, and a part of Terroir that isn't there yet. */
const SAID_BY_THE_PAGE = new Set<string>(["not_ready", "age_needed", "PEOPLE_AGE_NEEDED", "STORY_NOT_FOUND"]);

/** Never that nobody wrote: there may be more than this reader may see. */
function emptyWords(onlyNew: boolean, oneVintage: boolean): string {
  if (onlyNew) return oneVintage ? "Nothing new about this vintage." : "Nothing new.";
  return oneVintage ? "There is nothing to read about this vintage yet. Other vintages may have a story." : "There is nothing to read about this wine yet.";
}

const SAVED_NOT_READ = "That was saved, but we couldn’t load the story again. Check the connection, then try again.";
/** The story shows that the command was carried out. */
function isDone(command: StoryCommand, watch: Watch | null): boolean {
  return command.kind === "mark_read" ? watch !== null && watch.seenUntil >= command.readTo : (watch !== null) === (command.kind === "watch");
}

/** What has been said and done about this wine over time, from new to old. */
export function StoryPanel({ wineId, editionId: chosen, accountId }: WinePanelProps) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const editionId = useShownVintage(chosen, list, heading);
  const button = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  /** The last answer about older entries, with the first one it brought. */
  const [answered, setAnswered] = useState<{ first: StoryEntry | null } | null>(null);
  const [onlyNew, setOnlyNew] = useState(false);
  /** Also for a command that was sent before "Only new" was pressed. */
  const isOnlyNew = useRef(false);
  useEffect(() => { isOnlyNew.current = onlyNew; });
  const untilFree = useCallback((kept: string[], stopped?: AbortSignal) => sheetClosed(list, kept, heading, stopped), []);
  const { rows, more, isKnown, watch, task, problem, read, again, markRead, isBehind, isUnread } = useStory({ wineId, editionId, onlyNew, accountId, untilFree });
  const { send, busy: sending, problem: refused } = useWatch(accountId ?? "");
  /** The last command that was or may have been carried out. */
  const [last, setLast] = useState<{ command: StoryCommand; isSaved: boolean } | null>(null);
  // Until the story was read again, the buttons would have their old words.
  const busy = sending ?? (isBehind && last ? last.command.kind : null);

  // The button that was pressed moves down or goes, so the reader goes on at the first entry it brought, or can try again. It can also bring none: what was left went meanwhile.
  useEffect(() => {
    if (answered === null || !focusIsFree(button.current, heading.current)) return;
    const first = answered.first && list.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entryKey(answered.first))}"]`);
    (first ?? retry.current ?? button.current ?? list.current?.querySelector<HTMLElement>("li:last-of-type"))?.focus({ preventScroll: true });
  }, [answered]);

  async function readOlder() {
    const answer = await read("older");
    if (answer) setAnswered(answer);
  }

  async function run(command: StoryCommand) {
    const sent = await send(command);
    if (sent === false) return;
    // "Only new" ends with it, and until the whole story is read there is no entry.
    if (command.kind !== "watch" && isOnlyNew.current) await untilFree([]);
    // After no clear answer the story itself tells how things are. By now another vintage may be chosen.
    setLast({ command, isSaved: sent === true });
    if (command.kind !== "watch") setOnlyNew(false);
    again();
  }

  const isOffered = accountId !== null && isKnown;
  // "Only new" stays as long as it is on, also when the watch was taken off on another device.
  const hasButtons = isOffered && (onlyNew || (watch !== null && watch.newCount > 0));
  const isMarking = busy === "mark_read";
  const before = useRef({ hasButtons, isMarking });
  // These buttons can go, or were busy, and the focus with them.
  useEffect(() => {
    const isOver = (before.current.hasButtons && !hasButtons) || (before.current.isMarking && !isMarking);
    if (isOver && focusIsFree(null, heading.current)) heading.current?.focus({ preventScroll: true });
    before.current = { hasButtons, isMarking };
  });
  // Silent: a mark that didn't arrive only shows the same things as new once more.
  useSeen(list, rows, watch, (readTo) => {
    if (accountId === null) return;
    // Nobody pressed anything, so the reader stays where they are, unless the focus is on a button that goes now.
    if (focusIsFree(null, heading.current)) before.current.hasButtons = false;
    markRead(readTo);
    readAfter(sendStory({ version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "mark_read", wineId, readTo } }));
  });
  const isClear = refused?.code === "unknown" && last !== null && (isBehind || isDone(last.command, watch));

  if (problem && SAID_BY_THE_PAGE.has(problem.why.code)) return null;
  const failed = problem ? (
    <div className={styles.problem}>
      <p role="alert" className={styles.alert}>{last?.isSaved && isUnread ? SAVED_NOT_READ : problem.why.words}</p>
      <PressButton
        ref={retry}
        onClick={() => {
          // Once the entries are gone, the older ones can only follow from the top again.
          if (problem.task === "older" && rows !== null) return void readOlder();
          heading.current?.focus({ preventScroll: true });
          void read("all");
        }}
      >
        Try again
      </PressButton>
    </div>
  ) : null;
  return (
    <section aria-labelledby={id} className={styles.panel}>
      <WatchBar
        isOffered={isOffered} hasButtons={hasButtons} watch={watch} busy={busy} problem={isClear ? null : refused} onlyNew={onlyNew} onOnlyNew={setOnlyNew}
        onWatch={() => void run({ kind: "watch", wineId })} onUnwatch={() => void run({ kind: "unwatch", wineId })}
        onRead={() => { if (watch) void run({ kind: "mark_read", wineId, readTo: watch.readTo }); }}
      >
        <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">Story</h2>
      </WatchBar>
      {/* Beside the button that was pressed: the entries can be many screens long. */}
      {problem?.task === "all" ? failed : null}
      <p role="status" className={styles.status}>{rows === null && task !== null ? "Loading the story…" : ""}</p>
      {rows && rows.length > 0 ? (
        <ol ref={list} className={styles.entries}>
          {rows.map((entry) => (
            <li key={entryKey(entry)} data-entry={entryKey(entry)} tabIndex={-1} className={`${styles.entry} focus-ring`}><StoryEntryView entry={entry} accountId={accountId} /></li>
          ))}
        </ol>
      ) : rows ? <p className={styles.quiet}>{emptyWords(onlyNew, editionId !== null)}</p> : null}
      {problem?.task === "older" ? failed
        : more ? <PressButton ref={button} busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>Show older entries</PressButton> : null}
    </section>
  );
}
