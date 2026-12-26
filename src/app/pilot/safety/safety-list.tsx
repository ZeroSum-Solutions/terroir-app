"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { CARD } from "../setup/setup-api";
import type { SafetyPages } from "./use-safety-pages";

/** One titled list of the Safety page: loading, empty, failed, and the older rows. `rowKey` names a row for good. */
export function SafetyList<Row>({ title, about, empty, older, list, rowKey, heading, status, children }: {
  title: string; about?: string; empty: string; /** The words of the button that reads further. */ older: string;
  list: SafetyPages<Row>; rowKey: (row: Row) => string; heading?: Ref<HTMLHeadingElement>;
  /** What was just done here. */ status?: string; children: (row: Row) => ReactNode;
}) {
  const id = useId();
  const items = useRef<HTMLUListElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const { rows, more, task, problem, read } = list;

  // The button that was pressed may be gone, so the reader goes on at the first row it brought.
  useEffect(() => {
    if (target === null) return;
    items.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(target)}"]`)?.focus();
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
      ) : rows ? <p className="mt-sm text-control">{empty}</p> : null}
      {problem ? (
        <div className="mt-sm grid justify-items-start gap-sm">
          <p role="alert" className="text-control text-risk-ink">{problem.words}</p>
          {problem.code !== "unknown" ? null : <PressButton onClick={() => void (problem.task === "older" ? readOlder() : read("all"))}>Try again</PressButton>}
        </div>
      ) : more ? <PressButton className="mt-sm" busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>{older}</PressButton> : null}
    </section>
  );
}
