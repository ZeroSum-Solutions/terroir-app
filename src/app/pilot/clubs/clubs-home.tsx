"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_AREA_MAX, clubsFindTextSchema, type ClubsRead } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { TextField } from "../people/form-parts";
import { usePressGuard } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { ClubLink, ClubList } from "./club-list";
import { ClubsProblem, ClubsReader } from "./clubs-reader";
import { CLUB_PAGE, CLUBS_HOME } from "./clubs-words";
import { useClubsRead } from "./use-clubs-read";

/** A way to find a club. */
export function ClubsHome() {
  // The way to sign in names this address, so it is drawn again with it.
  useSearchParams();
  const last = useRef<string | null>(null);
  // What one person searched for isn't left for the next one on this device.
  const shownFor = useCallback((accountId: string | null) => {
    if (last.current !== null && last.current !== accountId) window.history.replaceState(null, "", CLUBS_HOME);
    last.current = accountId;
  }, []);
  return <ClubsReader>{(accountId, check) => <Home key={accountId ?? "visitor"} accountId={accountId} check={check} onShown={shownFor} />}</ClubsReader>;
}

function Home({ accountId, check, onShown }: { accountId: string | null; check: number; onShown: (accountId: string | null) => void }) {
  useLayoutEffect(() => { onShown(accountId); }, [onShown, accountId]);
  // The address keeps the search, for the way back from a club.
  const text = clubsFindTextSchema.safeParse(useSearchParams()?.get("text")).data;
  const [wrong, setWrong] = useState<{ words: string; text: string | undefined } | null>(null);
  const found = useClubsRead({ view: "clubs", text }, accountId, check);
  const router = useRouter(), form = useRef<HTMLFormElement>(null);
  const { moved, settledPress } = usePressGuard();
  const code = found.problem?.code;
  const foundText = foundWords(found.value, text) ?? (found.problem ? "" : "Loading…");
  // What is wrong with the field goes for good when another search shows.
  if (wrong && wrong.text !== text) setWrong(null);
  const wrongWords = wrong?.words ?? null;
  useEffect(() => { askForAge(code, router); }, [code, router]);
  // Only what is drawn counts: a read that says the same moves nothing.
  const drawn = JSON.stringify([found.value, foundText, found.problem?.words, wrongWords]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The address can change without the form, as on the way back, and the field is still the same one.
  useEffect(() => {
    const field = form.current?.querySelector("input");
    if (field) field.value = text ?? "";
  }, [text]);

  function search(event: FormEvent) {
    event.preventDefault();
    const typed = String(new FormData(form.current!).get("text") ?? "").trim(), parsed = clubsFindTextSchema.safeParse(typed);
    const problem = typed === "" || parsed.success ? null : typed.length < 2 ? "Type at least 2 letters." : "We can’t search for that. Use plain words.";
    setWrong(problem === null ? null : { words: problem, text });
    if (problem) return form.current?.querySelector("input")?.focus();
    if (parsed.data === text) return void found.read();
    window.history.replaceState(null, "", parsed.success ? `${CLUBS_HOME}?${new URLSearchParams({ text: parsed.data })}` : CLUBS_HOME);
  }

  if (code === "not_ready") return <ClubsProblem problem={found.problem!} />;
  return (
    <div className="grid gap-lg" onClickCapture={settledPress}>
      {/* Above the list, so that it stays where it is as the clubs come. */}
      <div><Link href={CLUB_PAGE} onClick={guarded(CLUB_PAGE)} className={SECONDARY_LINK}>Start a club</Link></div>
      <section className={CARD}>
        <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Find a club</h2>
        <form ref={form} role="search" onSubmit={search} noValidate className="mt-sm flex flex-wrap items-end gap-sm">
          <div className="min-w-0 flex-1 basis-56">
            <TextField id="find-club" name="text" type="search" enterKeyHint="search" label="Name, town or region" defaultValue={text} maxLength={CLUB_AREA_MAX} autoComplete="off" problems={{ text: wrongWords }} />
          </div>
          <PressButton type="submit" size="lg">Search</PressButton>
        </form>
        {/* The field may have the focus already, and then nobody would hear what is wrong with it. */}
        {wrongWords ? <p role="alert" className="sr-only">{wrongWords}</p> : null}
        <p role="status" className="mt-md text-control text-ink-soft empty:hidden">{foundText}</p>
        {found.problem && !found.problem.ofMore ? <div className="mt-md"><ClubsProblem problem={found.problem} of="clubs to find" onRetry={() => void found.read()} /></div> : null}
        <ClubList list={found} keyOf={(club) => club.clubId} more="Show more clubs">{(club) => <ClubLink club={club} />}</ClubList>
      </section>
    </div>
  );
}

/** What a search found. Private clubs are never in it, so it can't say that there are none. */
function foundWords(value: ClubsRead<"clubs"> | null, text: string | undefined): string | null {
  if (value === null) return null;
  const count = value.rows.length;
  if (text === undefined) return count === 0 ? "There are no clubs to find yet." : "";
  if (count === 0) return `We found no club with “${text}” in its name, town or region. Private clubs don’t show here.`;
  return `${value.next ? "More than " : ""}${count === 1 ? "1 club" : `${count} clubs`} found for “${text}”.`;
}
