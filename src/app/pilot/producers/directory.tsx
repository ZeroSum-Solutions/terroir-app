"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { PRODUCER_NAME_MAX, type ProducerQuery } from "@/domains/pilot/producers/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { INPUT } from "../setup/setup-api";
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
  // The server only knows the address that was first asked for, and this one changes here.
  const start = useSearchParams().get("name") ?? "";
  const [typed, setTyped] = useState(start);
  const [name, setName] = useState(asked(start));
  const ask = useCallback((next: string) => {
    setName(next);
    window.history.replaceState(null, "", `${window.location.pathname}${next ? `?${new URLSearchParams({ name: next })}` : ""}`);
  }, []);

  useEffect(() => {
    if (asked(typed) === name) return;
    const timer = setTimeout(() => ask(asked(typed)), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, name, ask]);

  const query: Extract<ProducerQuery, { view: "directory" }> = name ? { view: "directory", name } : { view: "directory" };
  const { rows, ...list } = useProducerList<"directory">(query);
  const code = list.problem?.code;
  useEffect(() => { askForAge(code, router); }, [code, router]);

  const add = `/pilot/producers?${new URLSearchParams({ add: name })}`;
  if (code === "not_ready") return <p className="text-control text-ink-soft">{list.problem!.words}</p>;
  return (
    <div className="grid gap-lg">
      <form role="search" onSubmit={(event) => { event.preventDefault(); ask(asked(typed)); }}>
        <label htmlFor={id} className="text-control">Name of the producer</label>
        <span className="relative block">
          <Search size={20} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-md mt-3xs -translate-y-1/2 text-ink-soft" />
          <input
            id={id} type="search" value={typed} maxLength={PRODUCER_NAME_MAX} autoComplete="off" spellCheck={false} enterKeyHint="search"
            onChange={(event) => setTyped(event.target.value)} className={`${INPUT} pl-2xl`}
          />
        </span>
      </form>
      <ProducerList
        rows={rows} list={list} rowKey={(card) => card.pageId}
        count={(found, more) => (found === 0 ? (name ? "No producer here has that name. Try fewer letters." : "There are no producers here yet.")
          : more ? `The first ${found} producers` : found === 1 ? "1 producer" : `${found} producers`)}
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
