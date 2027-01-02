"use client";

import { useEffect, useId, useRef, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIND_TEXT_MAX } from "@/domains/pilot/wines/port";
import { TextField } from "../people/form-parts";
import { PageFacts, titleOf, type PageRow } from "./page-facts";
import { useFound } from "./use-found";
import { isFinal } from "./wines-api";

/** Finds a page by its words, or lists them all without any, and lets somebody choose one. `not` is a page that they can't choose. */
export function FindPage({ text, not, onFind, onChoose }: { text: string; not: string | null; onFind: (text: string) => void; onChoose: (row: PageRow) => void }) {
  const id = useId(), list = useRef<HTMLUListElement>(null), awaited = useRef<number | null>(null);
  const { list: found, refused, retry, restart, more, isGoingOn } = useFound(text === "" ? {} : { text }, { pagesOnly: true });
  const rows = found?.wines.flatMap((row) => row.from === "page" && row.wineId !== not ? [row] : []) ?? [], count = rows.length;
  useEffect(() => {
    if (awaited.current === null || count <= awaited.current) return;
    list.current?.querySelectorAll("li")[awaited.current]?.focus();
    awaited.current = null;
  }, [count]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const words = String(new FormData(event.currentTarget).get("text")).trim();
    if (words === text) restart(); else onFind(words);
  }
  return (
    <>
      <form noValidate role="search" onSubmit={submit} className="grid justify-items-start gap-sm">
        <div className="w-full"><TextField id={id} name="text" problems={{}} label="Producer or wine" defaultValue={text} maxLength={FIND_TEXT_MAX} autoComplete="off" enterKeyHint="search" /></div>
        <PressButton type="submit">Search</PressButton>
      </form>
      <p role="status" className="text-ink-soft empty:hidden">{refused ? "" : found === null ? "Looking for pages…" : count === 0 && !found.next ? "No other page found. Check the spelling, or leave out a word." : ""}</p>
      {count > 0 ? (
        <ul ref={list} aria-label="Pages found" className="divide-y divide-rule border-y border-rule">
          {rows.map((row) => (
            <li key={row.wineId} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-sm py-sm focus-ring">
              <div className="min-w-0 flex-1 basis-48"><PageFacts page={row} /></div>
              <PressButton size="sm" aria-label={`This one: ${titleOf(row)}`} onClick={() => onChoose(row)}>This one</PressButton>
            </li>
          ))}
        </ul>
      ) : null}
      {refused ? (
        <div className="grid justify-items-start gap-sm">
          <p role="alert" className="text-risk-ink">{refused.message}</p>
          {isFinal(refused) ? null : <PressButton onClick={retry}>Try again</PressButton>}
        </div>
      ) : found?.next ? <div><PressButton busy={isGoingOn} onClick={() => { awaited.current = count; more(); }}>Show more</PressButton></div> : null}
    </>
  );
}
