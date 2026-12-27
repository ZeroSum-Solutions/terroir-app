"use client";

import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { CARD } from "../setup/setup-api";
import { focusIsFree } from "./free-focus";
import { mayPass } from "./safety-api";
import styles from "./safety.module.css";
import { Moved } from "./settled-press";
import { rowKey, type SafetyPages } from "./use-safety-pages";

/** One titled list of the Safety page: loading, empty, failed, and the older rows. */
export function SafetyList<Row extends Parameters<typeof rowKey>[0]>({ title, about, empty, older, list, heading, status, change, children }: {
  title: string; about?: string; empty: string; /** The words of the button that reads further. */ older: string;
  list: SafetyPages<Row>; heading?: Ref<HTMLHeadingElement>;
  /** What was just done here. */ status?: string; /** Another value when something in the rows moves what is on them. */ change?: string; children: (row: Row) => ReactNode;
}) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  /** Older rows were asked for and the answer is here, with the first row it brought. */
  const [answered, setAnswered] = useState<{ first: string | null } | null>(null);
  const { rows, more, task, problem, read } = list;
  const moved = useContext(Moved);
  // What comes and goes here brings another button under the finger, in the lists below it too. A list that was read again
  // and is the same moves nothing.
  const drawn = JSON.stringify(rows);
  useLayoutEffect(() => { moved(); }, [moved, drawn, more, problem, status, change]);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, which is where the button was.
  // Without one they go on at what can be pressed now, or at the last row.
  useEffect(() => {
    if (answered === null || !focusIsFree(button.current, section.current)) return;
    const rowsNow = section.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [];
    const first = [...rowsNow].find((row) => row.dataset.row === answered.first);
    for (const place of [first, retry.current, button.current, rowsNow[rowsNow.length - 1], section.current?.querySelector("h2")]) {
      place?.focus({ preventScroll: true });
      if (place && document.activeElement === place) return;
    }
  }, [answered]);

  async function readOlder() {
    const first = await read("older");
    setAnswered({ first: first && rowKey(first) });
  }

  return (
    <section ref={section} aria-labelledby={id} className={CARD}>
      <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{title}</h2>
      {about ? <p className="mt-xs text-control text-ink-soft">{about}</p> : null}
      <p role="status" className="text-control empty:hidden mt-sm">{status || (rows === null && task !== null ? "Loading…" : "")}</p>
      {rows && rows.length > 0 ? (
        <ul className="mt-sm">
          {rows.map((row) => <li key={rowKey(row)} data-row={rowKey(row)} tabIndex={-1} className="border-t border-rule py-sm text-control focus-ring">{children(row)}</li>)}
        </ul>
      ) : rows && !more ? <p className="mt-sm text-control">{empty}</p> : null}
      {problem ? (
        <div className="mt-sm grid justify-items-start gap-sm">
          <p role="alert" className={`${styles.problem} text-control`}>{problem.words}</p>
          {!mayPass(problem.code) ? null : (
            <PressButton
              ref={retry}
              onClick={() => {
                if (problem.task === "older") return void readOlder();
                // This button goes while the list is read.
                section.current?.querySelector("h2")?.focus({ preventScroll: true });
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
