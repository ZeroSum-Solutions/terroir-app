"use client";

import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { CARD } from "../setup/setup-api";
import { focusIsFree } from "./free-focus";
import styles from "./safety.module.css";
import { Moved } from "./settled-press";
import type { SafetyPages } from "./use-safety-pages";

/** One titled list of the Safety page: loading, empty, failed, and the older rows. `rowKey` names a row for good. */
export function SafetyList<Row>({ title, about, empty, older, list, rowKey, heading, status, change, children }: {
  title: string; about?: string; empty: string; /** The words of the button that reads further. */ older: string;
  list: SafetyPages<Row>; rowKey: (row: Row) => string; heading?: Ref<HTMLHeadingElement>;
  /** What was just done here. */ status?: string; /** Another value when something in the rows moves what is on them. */ change?: string; children: (row: Row) => ReactNode;
}) {
  const id = useId();
  const items = useRef<HTMLUListElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const { rows, more, task, problem, read } = list;
  const moved = useContext(Moved);
  // What comes and goes here brings another button under the finger, in the lists below it too. A list that was read again
  // and is the same moves nothing.
  const drawn = JSON.stringify(rows);
  useLayoutEffect(() => { moved(); }, [moved, drawn, more, problem, status, change]);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, which is where the button was.
  useEffect(() => {
    if (target === null) return;
    if (focusIsFree(button.current)) items.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(target)}"]`)?.focus({ preventScroll: true });
    queueMicrotask(() => setTarget(null));
  }, [target]);

  async function readOlder() {
    const first = await read("older");
    if (first) setTarget(rowKey(first));
  }

  return (
    <section aria-labelledby={id} className={CARD}>
      <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{title}</h2>
      {about ? <p className="mt-xs text-control text-ink-soft">{about}</p> : null}
      <p role="status" className="text-control empty:hidden mt-sm">{status || (rows === null && task !== null ? "Loading…" : "")}</p>
      {rows && rows.length > 0 ? (
        <ul ref={items} className="mt-sm">
          {rows.map((row) => <li key={rowKey(row)} data-row={rowKey(row)} tabIndex={-1} className="border-t border-rule py-sm text-control focus-ring">{children(row)}</li>)}
        </ul>
      ) : rows && !more ? <p className="mt-sm text-control">{empty}</p> : null}
      {problem ? (
        <div className="mt-sm grid justify-items-start gap-sm">
          <p role="alert" className={`${styles.problem} text-control`}>{problem.words}</p>
          {problem.code !== "unknown" ? null : (
            <PressButton
              onClick={(event) => {
                if (problem.task === "older") return void readOlder();
                // This button goes while the list is read.
                event.currentTarget.closest("section")?.querySelector("h2")?.focus({ preventScroll: true });
                void read("all");
              }}
            >
              Try again
            </PressButton>
          )}
        </div>
      ) : more ? <PressButton ref={button} className="mt-sm" busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>{older}</PressButton> : null}
    </section>
  );
}
