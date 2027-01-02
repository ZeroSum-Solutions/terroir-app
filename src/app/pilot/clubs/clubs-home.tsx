"use client";

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_AREA_MAX, clubsFindTextSchema, type ClubPlace, type ClubsRead } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { TextField } from "../people/form-parts";
import { useFocusTrail } from "../people/use-focus-trail";
import { Moved, usePressGuard } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { ClubActions } from "./club-actions";
import { ClubLink, ClubList } from "./club-list";
import { type ClubListCategory, type ClubListFilterConfig } from "./club-list-filters";
import { ClubsProblem, ClubsReader } from "./clubs-reader";
import { CLUB_PAGE, CLUBS_HOME, mineNote, PLACE_WORDS } from "./clubs-words";
import { MyPast, NextTastings } from "./event-list";
import { useMayGoOn } from "./last-press";
import { MyNotes } from "./my-notes";
import { useClubsCommand, type ClubsSender } from "./use-clubs-command";
import { useClubsRead } from "./use-clubs-read";
import { useActed, useLastDone } from "./use-last-done";

/** The person's own clubs, and a way to find others. */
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
  const code = found.problem?.code, isUnread = found.busy || code === "unknown", [wasShut, setWasShut] = useState(false);
  // Without an age answer no club opens for them. That stays so until a read says otherwise.
  const isShut = code === "PEOPLE_AGE_NEEDED" || (wasShut && isUnread);
  if (isShut !== wasShut) setWasShut(isShut);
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
  const page = (
    <>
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
    </>
  );
  return (
    <div className="grid gap-lg" onClickCapture={settledPress}>
      {accountId === null ? page : <Moved value={moved}><WithMine accountId={accountId} check={check} isShut={isShut}>{page}</WithMine></Moved>}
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

type MyClubRow = ClubsRead<"mine">["rows"][number];
const keyOfClub = (row: MyClubRow) => row.clubId;
const MY_CLUB_CATEGORIES: readonly ClubListCategory<MyClubRow>[] = [
  { id: "attention", label: "Needs attention", match: (row) => row.can.includes("take_role") || (row.waiting ?? 0) > 0 },
  { id: "organiser", label: "You run this club", match: (row) => row.place === "organiser" },
  { id: "member", label: "Member", match: (row) => row.place === "member" },
  { id: "invited", label: "Invited", match: (row) => row.place === "invited" },
  { id: "asked", label: "Asked to join", match: (row) => row.place === "asked" },
];

/**
 * The person's own clubs and next tastings above the rest of the page. The rest waits for them, or they would shove it down under a
 * finger. There is no such list for somebody who is in no club: the search is their way in.
 */
function WithMine({ accountId, check, isShut, children }: {
  accountId: string; check: number; /** This person can't open a club's page now, but may still leave a club. */ isShut: boolean; children: ReactNode;
}) {
  const mine = useClubsRead({ view: "mine" }, accountId, check), { value, mark, problem, busy, read } = mine;
  const rows = useMemo(() => value?.rows ?? [], [value]);
  const next = useClubsRead({ view: "my_events", when: "coming" }, accountId, check), moved = useContext(Moved);
  const reread = () => void read(), sender = useClubsCommand(accountId, { shows: mark, reread, check });
  const { last, isFresh, done, drop } = useLastDone<{ words: string }>(check, mark), { isActed, act } = useActed(mark);
  const [pressed, setPressed] = useState<string | null>(null), line = useRef<HTMLParagraphElement>(null), mayGoOn = useMayGoOn();
  const [clubCategory, setClubCategory] = useState("all");
  const [suppressGoneFocus, setSuppressGoneFocus] = useState(false);
  const [isOpen, setIsOpen] = useState(false), [wasShown, setWasShown] = useState(false);
  if (!isOpen && (value || problem) && (next.value || next.problem)) setIsOpen(true);
  // Nobody hears that they have no clubs because they haven't joined. An account that is turned off has clubs that it can't show.
  const unread = problem?.code === "unknown" || problem?.code === "SETUP_ACTOR_DISABLED" ? problem : null;
  const visibleRows = useMemo(() => {
    if (clubCategory === "all") return rows;
    const chosen = MY_CLUB_CATEGORIES.find((item) => item.id === clubCategory);
    return chosen ? rows.filter(chosen.match) : rows;
  }, [rows, clubCategory]);
  // About a club that has left the list or is hidden by the active filter.
  const gone = sender.problem && !visibleRows.some(({ clubId }) => clubId === pressed) ? sender.problem : null;
  const handleClubFilterFocus = useCallback((focused: boolean) => {
    if (!gone) setSuppressGoneFocus(focused);
  }, [gone]);
  const clubFilter = useMemo<ClubListFilterConfig<MyClubRow>>(() => ({
    categoryLabel: "Filter your clubs",
    allCategoryLabel: "All clubs",
    categories: MY_CLUB_CATEGORIES,
    singular: "club",
    plural: "clubs",
    category: clubCategory,
    onCategory: setClubCategory,
    onFilterFocusChange: handleClubFilterFocus,
  }), [clubCategory, handleClubFilterFocus]);
  const said = last && isFresh ? last.words : "", isAgain = wasShown && value === null && busy;
  const isShown = said !== "" || unread !== null || gone !== null || rows.length > 0 || isAgain;
  if (isShown !== wasShown) setWasShown(isShown);
  const drawn = JSON.stringify([value, said, unread?.words, isAgain, sender.problem?.words, isShut]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (last && mayGoOn(line.current)) line.current?.focus(); }, [last, mayGoOn]);
  const trail = useFocusTrail();
  if (!isOpen) return <p role="status" className="text-control text-ink-soft">Loading…</p>;
  return (
    <div tabIndex={-1} className="grid gap-lg outline-none" {...trail}>
      {isShown ? (
        <section className={CARD}>
          <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Your clubs</h2>
          <p ref={line} role="status" tabIndex={-1} className="mt-sm text-control font-medium empty:hidden focus-ring">{said || (isAgain ? "Loading…" : "")}</p>
          {gone ? <div className="mt-sm"><ClubsProblem problem={gone} pressed={!suppressGoneFocus} /></div> : null}
          {unread && !unread.ofMore ? <div className="mt-sm"><ClubsProblem problem={unread} of="your clubs" onRetry={() => { reread(); if (next.problem) void next.read(); }} /></div> : null}
          <ClubList list={mine} keyOf={keyOfClub} more="Show more of your clubs" filter={clubFilter}>
            {(row) => (row.club && !isShut ? <ClubLink club={row.club} note={mineNote(row)} /> : (
              <WayOut
                row={row} sender={{ ...sender, problem: pressed === row.clubId ? sender.problem : null, send: (command) => { setPressed(row.clubId); setSuppressGoneFocus(false); drop(); return sender.send(command); } }}
                above={unread?.words} isOld={isActed(row.clubId)} onDone={(words) => { done({ words }); act(row.clubId); reread(); }} onAsk={() => { drop(); reread(); }}
              />
            ))}
          </ClubList>
        </section>
      ) : null}
      {/* Without a connection one notice is enough. */}
      <NextTastings list={unread ? { ...next, problem: null } : next} />
      {children}
      {next.value ? <MyPast accountId={accountId} check={check} /> : null}
      {/* Their own words are theirs to delete, also before they confirm their age. */}
      {next.value || next.problem?.code === "PEOPLE_AGE_NEEDED" ? <MyNotes accountId={accountId} check={check} /> : null}
    </div>
  );
}

/** A club without a page for this person, so the ways out of it stand here: a moderator took it down, or they have to confirm their age first. */
function WayOut({ row, sender, above, isOld, onDone, onAsk }: {
  row: ClubsRead<"mine">["rows"][number]; /** Its problem is about this club. */ sender: ClubsSender; /** What a notice above the list says. */ above: string | undefined;
  /** Something was done here, and the list hasn't been read since. */ isOld: boolean; onDone: (words: string, place: ClubPlace) => void; onAsk: () => void;
}) {
  const id = useId(), { clubId, club, place, since, can } = row, day = new Date(since).toLocaleDateString("en-US", { dateStyle: "long" });
  return (
    <div role="group" aria-labelledby={id} className="grid gap-sm py-xs">
      {club ? <p id={id} className="wrap-anywhere"><bdi className="font-semibold">{club.name}</bdi>{isOld ? null : <span className="block font-medium">{mineNote(row)}</span>}</p> : (
        // Nothing names the club, so the day tells two of them apart. Whoever runs it may have come in long before they did.
        <p id={id}>A moderator took this club down. {isOld ? null : <span className="block font-medium">{PLACE_WORDS[place]} · {place === "organiser" ? "in it since" : "since"} {day}</span>}</p>
      )}
      {sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
      {isOld ? null : <ClubActions clubId={clubId} place={place} can={can} closed={club?.closed ?? false} access={club?.access ?? null} sender={sender} above={above} onDone={onDone} onAsk={onAsk} />}
    </div>
  );
}
