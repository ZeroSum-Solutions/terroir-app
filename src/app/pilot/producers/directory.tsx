"use client";

import { Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { PRODUCER_NAME_MAX, type ProducerQuery } from "@/domains/pilot/producers/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";
import { DirectoryFilters, filterProducers } from "./directory-filters";
import { ProducerList, ProducerRow } from "./producer-list";
import { MANAGE } from "./producer-words";
import { useProducerList } from "./use-producer-list";

/** Typing this long ago counts as a question. */
const PAUSE_MS = 250;
/** What was typed as the port takes it, or nothing. */
const asked = (typed: string) => typed.replace(/[\p{Cc}\p{Cs}]/gu, " ").trim();

/** Every producer, or those whose name was asked for. The question stands in the address, so coming back brings it back. */
export function Directory() {
  const id = useId();
  const router = useRouter();
  const searchInput = useRef<HTMLInputElement>(null);
  const start = useSearchParams().get("name") ?? "";
  const [typed, setTyped] = useState(start);
  const [name, setName] = useState(asked(start));
  const [country, setCountry] = useState("");
  const [claimedOnly, setClaimedOnly] = useState(false);
  /** What stands in the address, as far as this page knows. */
  const stood = useRef(start);
  const ask = useCallback((next: string) => {
    // Noted here and not at the next draw, or a question from here would look like a press in the menu.
    stood.current = next;
    setName(next);
    window.history.replaceState(null, "", `${window.location.pathname}${next ? `?${new URLSearchParams({ name: next })}` : ""}`);
  }, []);

  /** A press in the menu, or Back, changes the address too. Words that nobody has asked for yet stay, and are asked for next. */
  const follow = useCallback(() => {
    const before = stood.current, now = new URLSearchParams(window.location.search).get("name") ?? "";
    if (now === before) return;
    stood.current = now;
    setTyped((words) => asked(words) === asked(before) ? now : words);
    setName(asked(now));
  }, []);
  // After each draw, because the router is late with a question from here, and never tells of one that is gone again by then.
  useEffect(() => { follow(); });

  useEffect(() => {
    if (asked(typed) === name) return;
    const timer = setTimeout(() => ask(asked(typed)), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, name, ask]);

  const query: Extract<ProducerQuery, { view: "directory" }> = name ? { view: "directory", name } : { view: "directory" };
  const { rows, ...list } = useProducerList<"directory">(query);
  const code = list.problem?.code;
  useEffect(() => { askForAge(code, router); }, [code, router]);

  const hasFilter = country !== "" || claimedOnly;
  const visibleRows = rows === null ? null : filterProducers(rows, country, claimedOnly);
  const totalLoaded = rows?.length ?? 0;

  function clearSearch() {
    setTyped("");
    ask("");
    searchInput.current?.focus();
  }
  function clearFilters() {
    setCountry("");
    setClaimedOnly(false);
    searchInput.current?.focus();
  }

  const add = `/pilot/producers?${new URLSearchParams({ add: name })}`;
  if (code === "not_ready") return <p className="text-control text-ink-soft">{list.problem!.words}</p>;
  return (
    <div className="grid gap-lg">
      <form role="search" onSubmit={(event) => { event.preventDefault(); ask(asked(typed)); }}>
        <label htmlFor={id} className="text-control">Name of the producer</label>
        <div className="relative mt-xs">
          <Search size={20} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-md -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchInput}
            id={id} type="search" value={typed} maxLength={PRODUCER_NAME_MAX} autoComplete="off" spellCheck={false} enterKeyHint="search"
            onChange={(event) => setTyped(event.target.value)}
            className={cn(INPUT, "mt-0 pl-2xl [&::-webkit-search-cancel-button]:hidden", typed ? "pr-12" : "")}
          />
          {typed ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={clearSearch}
              className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </form>
      {rows && !list.old ? (
        <DirectoryFilters
          rows={rows}
          country={country}
          onCountry={setCountry}
          claimedOnly={claimedOnly}
          onClaimedOnly={setClaimedOnly}
          fallbackFocus={searchInput}
        />
      ) : null}
      <ProducerList
        rows={visibleRows} list={list} rowKey={(card) => card.pageId}
        empty={hasFilter && totalLoaded > 0 ? (
          <button
            type="button"
            onClick={clearFilters}
            className="min-h-11 rounded-pill border border-edge bg-surface px-md text-body-sm font-medium text-ink transition-colors hover:border-ink focus-ring"
          >
            Clear filters
          </button>
        ) : null}
        count={(found, more) => {
          if (hasFilter && totalLoaded > 0) {
            if (found === 0) return `No ${more ? "loaded " : ""}producer matches these filters.`;
            return `Showing ${found} of ${totalLoaded} ${more ? "loaded " : ""}${totalLoaded === 1 ? "producer" : "producers"}`;
          }
          return found === 0 ? (name ? "No producer here has that name. Try fewer letters." : "There are no producers here yet.")
            : more ? `The first ${found} producers` : found === 1 ? "1 producer" : `${found} producers`;
        }}
      >
        {(card) => <ProducerRow card={card} />}
      </ProducerList>
      {code === "PEOPLE_AGE_NEEDED" ? null : (
        <div className="flex flex-wrap gap-xs">
          <Link href={add} onClick={guarded(add)} className={SECONDARY_LINK}>Add a missing producer</Link>
          <Link href={MANAGE} onClick={guarded(MANAGE)} className={SECONDARY_LINK}>Your producers</Link>
        </div>
      )}
    </div>
  );
}
