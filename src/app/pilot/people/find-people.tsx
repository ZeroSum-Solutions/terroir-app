"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIND_LIMIT, findTextSchema, HANDLE_MAX, HANDLE_MIN, type MyMembership, type Person } from "@/domains/pilot/people/port";
import { RefusedLine, TextField, type Refused } from "./form-parts";
import { findPeople } from "./people-api";
import { PersonName } from "./person-name";
import { useFocusTrail } from "./use-focus-trail";
import { useWhoAgain } from "./use-who-again";

type Joined = Extract<MyMembership, { state: "joined" }>;

/**
 * Looks a member up by their handle. The words never tell whether someone exists who can't be found this way: the server
 * says nothing about them, and so does this.
 */
export function FindPeople({ me }: { me: Joined }) {
  const id = useId();
  const field = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** A new object for each press, so the same handle can be looked up again. */
  const [asked, setAsked] = useState<{ handle: string } | null>(null);
  const [found, setFound] = useState<{ handle: string; people: Person[] } | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const askWho = useWhoAgain(), trail = useFocusTrail();

  // `me` is new after each check of who is here, so a name that is hidden or blocked since then goes from the screen.
  useEffect(() => {
    if (!asked) return;
    const controller = new AbortController();
    void findPeople(asked.handle, controller.signal).then((sent) => {
      if (controller.signal.aborted) return;
      if (sent.ok) { askWho(null); setFound({ handle: asked.handle, people: sent.data.people }); setRefused(null); return; }
      setFound(null);
      if (!askWho(sent)) setRefused(sent);
    });
    return () => controller.abort();
  }, [asked, me, askWho]);

  function look(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const handle = findTextSchema.safeParse(new FormData(event.currentTarget).get("handle"));
    setProblem(handle.success ? null : `Type ${HANDLE_MIN} to ${HANDLE_MAX} characters of a handle. It starts with a letter, and has only letters, numbers and underscores.`);
    setRefused(null);
    if (handle.success) { setAsked({ handle: handle.data }); return; }
    setAsked(null); setFound(null);
    field.current?.querySelector("input")?.focus();
  }

  const looking = asked !== null && found?.handle !== asked.handle && refused === null;
  const count = found?.people.length ?? 0;
  return (
    <section aria-labelledby={`${id}-title`} tabIndex={-1} {...trail} className="grid gap-sm outline-none">
      <h2 id={`${id}-title`} className="font-serif text-subheading">Find someone</h2>
      <form ref={field} role="search" onSubmit={look} noValidate className="grid gap-sm">
        <TextField id={id} name="handle" problems={{ handle: problem }} label="Handle" hint="Such as @cellar_door. The start of it is often enough." type="search" autoComplete="off" autoCorrect="off" enterKeyHint="search" />
        <PressButton type="submit" className="justify-self-start">Find</PressButton>
      </form>
      <p role="status" className="text-control text-ink-soft empty:hidden">{looking ? "Looking…" : !found ? "" : count === 0 ? "We found nobody for that." : count === 1 ? "1 person found." : `${count} people found.`}</p>
      {refused ? <RefusedLine refused={refused} page="/pilot/people" /> : null}
      {found && !looking && count > 0 ? (
        <ul aria-label="People found" className="border-t border-rule text-control">
          {found.people.map((person) => person.state === "member" ? (
            <li key={person.memberId} className="border-b border-rule py-sm"><PersonName person={person} isMe={person.memberId === me.profile.memberId} /></li>
          ) : null)}
        </ul>
      ) : null}
      {found && !looking && count === 0 ? <p className="text-control text-ink-soft">Check the spelling, or type the whole handle. The start of a handle finds only people whose profile is open to every member.</p> : null}
      {count === FIND_LIMIT && !looking ? <p className="text-control text-ink-soft">These are the first {FIND_LIMIT}. Type more of the handle to see fewer.</p> : null}
    </section>
  );
}
