"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIND_LIMIT, findTextSchema, HANDLE_MAX, HANDLE_MIN } from "@/domains/pilot/people/port";

import { TextField } from "../../people/form-parts";
import { Moved } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { findMembers, type Sent } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { InviteButton } from "../invite-button";
import { useMayGoOn } from "../last-press";
import { PersonName } from "./person-name";

type Found = { handle: string; people: Extract<Awaited<ReturnType<typeof findMembers>>, { ok: true }>["value"]; /** There may be more than these. */ isCut: boolean; /** Which search it was. */ search: number };

/** The start of a handle finds only some profiles, so a search never says that somebody isn't on Terroir. */
function foundWords({ handle, people: { length }, isCut }: Found): string {
  if (length === 0) return `We found nobody else for “${handle}”. If that is only the start of their handle, type the whole of it.`;
  return `${isCut ? "The first " : ""}${length === 1 ? "1 person" : `${length} people`} for “${handle}”.${isCut ? " Type more of the handle to find others." : ""}`;
}

/** Finds a member of Terroir by handle and invites them to this club. */
export function FindPerson({ clubId, accountId, myId, since, onInvite, onInvited }: {
  clubId: string; accountId: string; myId: string; /** Another value once what became of an invite may be untrue. */ since: string; /** An invite was pressed. */ onInvite: () => void; /** Somebody was invited, or could not be. */ onInvited: () => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState<Extract<Sent<never>, { ok: false }> | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Whose invite is on its way. Another search waits for it, or what became of it would never be told.
  const [invited, setInvited] = useState<readonly string[]>([]);
  const form = useRef<HTMLFormElement>(null), line = useRef<HTMLParagraphElement>(null), reading = useRef<AbortController | null>(null), searches = useRef(0);
  const moved = useContext(Moved), mayGoOn = useMayGoOn();
  useLayoutEffect(() => { moved(); }, [moved, found, problem, wrong, busy]);
  useEffect(() => () => reading.current?.abort(), []);
  // The button loses the focus while it is busy. The people come after this line.
  useEffect(() => { if (found && mayGoOn(line.current)) line.current?.focus(); }, [found, mayGoOn]);

  async function find(event?: FormEvent) {
    event?.preventDefault();
    const typed = findTextSchema.safeParse(String(new FormData(form.current!).get("handle") ?? ""));
    setWrong(typed.success ? null : `Type at least the first ${HANDLE_MIN} letters of their handle. It has only letters, numbers and underscores.`);
    if (!typed.success) return form.current?.querySelector("input")?.focus();
    const { signal } = reading.current = new AbortController();
    setBusy(true);
    setProblem(null);
    // The people go too: an answer to an invite that is sent now would come after they went.
    setFound(null);
    try {
      const sent = await findMembers(typed.data, signal);
      if (signal.aborted) return;
      searches.current += 1;
      setFound(sent.ok ? { handle: typed.data, people: sent.value.filter(({ memberId }) => memberId !== myId), isCut: sent.value.length === FIND_LIMIT, search: searches.current } : null);
      setProblem(sent.ok ? null : sent);
      setBusy(false);
    } catch {
      // Stopped, because the page went.
    }
  }

  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Invite somebody</h2>
      <form ref={form} role="search" onSubmit={find} noValidate className="mt-sm flex flex-wrap items-end gap-sm">
        <div className="min-w-0 flex-1 basis-56">
          <TextField
            id="find-person" name="handle" type="search" enterKeyHint="search" label="Their whole handle" hint={`The first ${HANDLE_MIN} letters are enough for somebody with an open profile.`}
            maxLength={HANDLE_MAX + 1} autoComplete="off" autoCorrect="off" problems={{ handle: wrong }}
          />
        </div>
        <PressButton type="submit" size="lg" busy={busy} disabled={invited.length > 0}>Find</PressButton>
      </form>
      {/* The field may have the focus already, and then nobody would hear what is wrong with it. */}
      {wrong ? <p role="alert" className="sr-only">{wrong}</p> : null}
      <p ref={line} role="status" tabIndex={-1} className="mt-md text-control text-ink-soft empty:hidden focus-ring">{busy ? "Looking…" : found ? foundWords(found) : ""}</p>
      {problem ? <div className="mt-md"><ClubsProblem problem={problem} of="invite somebody" onRetry={() => void find()} pressed /></div> : null}
      {found && found.people.length > 0 ? (
        <ul className="mt-sm">
          {found.people.map((person) => (
            <li key={person.memberId} className="flex flex-wrap items-center justify-between gap-sm border-t border-rule py-xs text-control first:border-t-0">
              <div className="min-w-0 flex-1 basis-40"><PersonName person={person} /></div>
              <InviteButton
                key={found.search} since={since} clubId={clubId} memberId={person.memberId} accountId={accountId} label={person.displayName}
                onPress={() => { setInvited((others) => [...others, person.memberId]); onInvite(); }} onDone={() => { setInvited((others) => others.filter((one) => one !== person.memberId)); onInvited(); }}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
