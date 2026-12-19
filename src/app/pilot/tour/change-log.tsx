"use client";

import type { Change } from "./stock";

export type LoggedChange = { id: number; text: string };

/** Entries kept on screen; older ones scroll off the top of the list. */
const KEPT = 5;

/** One plain sentence for a confirmed change, with where the stock stands now. */
export function loggedText(change: Change): string {
  const { wine, next } = change;
  const sealed = `${next.bottles} sealed ${next.bottles === 1 ? "bottle" : "bottles"}`;
  const open = `${next.remaining} ml left in the open bottle`;
  const stock = change.action === "pour" ? open : change.action === "open" ? `${open} and ${sealed}` : sealed;
  return `${change.receipt} in bin ${wine.bin}. Now ${stock}.`;
}

/** The log line for a count that has just reached every bin. */
export function completeText(wines: number): string {
  return `Count complete: ${wines} ${wines === 1 ? "bin" : "bins"} counted.`;
}

/** The newest entries, oldest first. */
export function appendLogged(items: LoggedChange[], id: number, text: string): LoggedChange[] {
  return [...items, { id, text }].slice(-KEPT);
}

/**
 * A visible list of what the tour has confirmed, and the only live region in
 * the tour. The log wraps the list, so the list keeps its list semantics. It
 * only ever gains items, so each confirmed change is a new node and is
 * announced once, even when its words match the one before. Nothing in it
 * steals focus, and nothing but a confirmed change, a finished count or a
 * reset writes to it.
 */
export function ChangeLog({ items }: { items: LoggedChange[] }) {
  return (
    <section className="mt-lg flex flex-col gap-xs" aria-label="Confirmed changes">
      {items.length ? <h2 className="text-body-sm font-semibold text-ink">Confirmed in this tour</h2> : null}
      <div role="log" aria-live="polite" aria-relevant="additions">
        <ol className="m-0 flex list-none flex-col gap-3xs p-0">
          {items.map((item) => (
            <li key={item.id} className="text-body-sm text-ink-soft">
              {item.text}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
