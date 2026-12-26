"use client";

import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StoryEntry } from "@/domains/pilot/story/port";

import { focusIsFree } from "../safety/free-focus";
import type { WinePanelProps } from "../shell/wine-panels";
import { StoryEntryView } from "./story-entry";
import styles from "./story.module.css";
import { entryKey, useStory } from "./use-story";

/** The page around the panel says these itself, once: the age question, a wine that is gone, and a part of Terroir that isn't there yet. */
const SAID_BY_THE_PAGE = new Set<string>(["not_ready", "age_needed", "PEOPLE_AGE_NEEDED", "STORY_NOT_FOUND"]);

/** What has been said and done about this wine over time, from new to old. It never says that nobody wrote: there may be more than this reader may see. */
export function StoryPanel({ wineId, editionId, accountId }: WinePanelProps) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  /** The last answer about older entries, with the first one it brought. */
  const [answered, setAnswered] = useState<{ first: StoryEntry | null } | null>(null);
  const { rows, more, task, problem, read } = useStory({ wineId, editionId, accountId });

  // The button that was pressed moves down or goes, so the reader goes on at the first entry it brought, or can try again.
  useEffect(() => {
    if (answered === null || !focusIsFree(button.current, heading.current)) return;
    const first = answered.first && list.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entryKey(answered.first))}"]`);
    (first ?? retry.current ?? button.current)?.focus({ preventScroll: true });
  }, [answered]);

  async function readOlder() {
    const answer = await read("older");
    if (answer) setAnswered(answer);
  }

  if (problem && SAID_BY_THE_PAGE.has(problem.why.code)) return null;
  return (
    <section aria-labelledby={id} className={styles.panel}>
      <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">Story</h2>
      <p role="status" className={styles.status}>{rows === null && task !== null ? "Loading the story…" : ""}</p>
      {rows && rows.length > 0 ? (
        <ol ref={list} className={styles.entries}>
          {rows.map((entry) => (
            <li key={entryKey(entry)} data-entry={entryKey(entry)} tabIndex={-1} className={`${styles.entry} focus-ring`}><StoryEntryView entry={entry} accountId={accountId} /></li>
          ))}
        </ol>
      ) : rows ? <p className={styles.quiet}>{editionId === null ? "There is nothing to read about this wine yet." : "There is nothing to read about this vintage yet. Other vintages may have a story."}</p> : null}
      {problem ? (
        <div className={styles.problem}>
          <p role="alert">{problem.why.words}</p>
          <PressButton
            ref={retry}
            onClick={() => {
              // Once the entries are gone, the older ones can only follow from the top again.
              if (problem.task === "older" && rows !== null) return void readOlder();
              heading.current?.focus({ preventScroll: true });
              void read("first");
            }}
          >
            Try again
          </PressButton>
        </div>
      ) : more ? <PressButton ref={button} busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>Show older entries</PressButton> : null}
    </section>
  );
}
