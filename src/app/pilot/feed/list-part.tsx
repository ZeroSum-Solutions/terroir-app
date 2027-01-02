"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RISK_NOTICE } from "../people/form-parts";
import { useFocusTrail } from "../people/use-focus-trail";
import { useBehindSheets } from "./use-behind-sheets";
import { useFirstNew, useOpenPages, useRows, type Read } from "./use-rows";
import { asItIs, isQuiet, useReader } from "./use-visitor";

export type ListPartProps<R> = {
  title: string; /** The title is on the screen already, so only a screen reader gets it here. */ hidesTitle?: boolean; /** On the button for further rows. */ more: string; /** What it says when there is nothing to read. */ empty: string;
  /** Stays the same between two draws. */
  read: Read<R>; accountId: string | null; /** Another one reads the rows again. */ turn?: number; /** The name to keep it by: see `useRows`. */ kept?: string;
  idOf: (row: R) => string; /** One row. While a sheet of its own is open, the rows stay as they are. */ children: (row: R) => ReactNode;
  /** Goes above the rows, once Terroir has opened them, and stays from then on. */ head?: ReactNode;
  /** How many are there at first. */ first: number; /** It takes its room from the start. */ isAlwaysThere?: boolean;
};

/**
 * A list below something that it is about, such as the posts about a wine, for a visitor too. It takes no room while there is nothing in
 * it. Once somebody is in it or was told of a failure, it stays, and then `empty` says that there is nothing to read.
 */
export function ListPart<R>({ title, hidesTitle = false, more: moreWords, empty, read, accountId, turn, kept, idOf, children, head = null, first, isAlwaysThere = false }: ListPartProps<R>) {
  const id = useId();
  const { part, show } = useBehindSheets();
  const { shown, refused, readAgain, growing, showMore } = useRows(read, useReader(accountId, turn), { show, about: asItIs, kept });
  /** Whether more than the first few are there. It is kept as if it were one more page of a list beside this one. */
  const [isOpen, setOpen] = useState(false), opened = useOpenPages(kept && `${kept}Whole`);
  if (shown && !isOpen && opened && opened.before() > 1) setOpen(true);
  // With each answer, as the router drops it when somebody follows a link to the page where they are.
  useEffect(() => { if (isOpen) opened?.keep(2); }, [isOpen, opened, shown]);
  const [isKept, setKept] = useState(isAlwaysThere), [hasOpened, setHasOpened] = useState(false);
  const all = shown?.rows ?? [], rows = isOpen ? all : all.slice(0, first);
  const list = useFirstNew(rows.length, growing), trail = useFocusTrail();
  const isLost = refused !== null && !isQuiet(refused);
  if (isLost && !isKept) setKept(true);
  if (shown && !hasOpened) setHasOpened(true);
  const top = hasOpened ? head : null;
  if (all.length === 0 && !isKept && top === null) return null;

  function more() {
    if (rows.length === all.length) showMore();
    // Those that are here already need no wait, so the focus goes to the first of them at once.
    flushSync(() => setOpen(true));
    if (rows.length < all.length) (list.current?.children[rows.length] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }
  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} onFocus={(event) => { trail.onFocus(event); setKept(true); }} className="grid gap-md outline-none">
      <h2 id={id} className={hidesTitle ? "sr-only" : "font-serif text-heading-sm font-bold"}>{title}</h2>
      {top}
      {all.length > 0 || isLost ? null : <p role={shown || refused ? undefined : "status"} className="text-control text-ink-soft">{refused ? refused.message : shown ? empty : "Loading…"}</p>}
      {rows.length > 0 ? (
        <div ref={part}>
          <ul ref={list} tabIndex={-1} aria-labelledby={id} className="grid gap-md outline-none">{rows.map((row) => <li key={idOf(row)} tabIndex={-1} className="outline-none">{children(row)}</li>)}</ul>
        </div>
      ) : null}
      {isLost ? (
        <div className="grid justify-items-start gap-sm">
          <p role="alert" className={RISK_NOTICE}>{refused.message}</p>
          <PressButton onClick={readAgain}>Try again</PressButton>
        </div>
      ) : rows.length < all.length || shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={more}>{growing ? "Loading…" : moreWords}</PressButton> : null}
    </section>
  );
}
