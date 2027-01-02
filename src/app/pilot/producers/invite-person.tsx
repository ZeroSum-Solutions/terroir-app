"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { PRODUCER_ROLES, type ProducerRole } from "@/domains/pilot/producers/port";
import { RISK_NOTICE, TextField } from "../people/form-parts";
import { focusIsFree } from "../safety/free-focus";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { CARD } from "../setup/setup-api";
import { findPeople, NOT_A_HANDLE, type Found } from "./find-people";
import { PersonName, ROLE_WORDS } from "./producer-words";
import { useProducerCommand } from "./use-producer-command";
import { WayOn } from "./way-on";

/** A manager looks somebody up by handle and asks them onto the team. An open sheet stays when they may not any more: the answer to it says why. */
export function InvitePerson({ may, pageId, accountId, onDone, onStale }: { may: boolean; pageId: string; accountId: string; onDone: (text: string) => void; /** The team may have changed. */ onStale: () => void }) {
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof findPeople>> | null>(null);
  const [looking, setLooking] = useState(false);
  const [asked, setAsked] = useState<Found | null>(null);
  const form = useRef<HTMLFormElement>(null), find = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null);
  const latest = useRef(0);

  const found = answer?.ok ? answer.people : [];
  /** Why nobody was looked up. Only a word that is no handle is wrong in the field. */
  const failed = answer?.ok === false ? answer.words : null;
  const line = failed === NOT_A_HANDLE ? "Nobody was looked up. Check the handle." : failed ?? (!answer ? ""
    : found.length === 0 ? "We can’t find anybody with that handle. Type all of it: some people can only be found that way." : found.length === 1 ? "1 person found" : `${found.length} people found`);

  // The button loses the focus while it looks. The person goes on at the people who were found, or at the field that needs another try.
  useEffect(() => {
    if (answer?.ok && answer.people.length > 0) { if (focusIsFree(find.current)) list.current?.focus({ preventScroll: true }); }
    else if (answer && focusIsFree(form.current)) form.current?.querySelector("input")?.focus();
  }, [answer]);

  async function look(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mine = latest.current += 1;
    setLooking(true);
    setAnswer(null);
    const next = await findPeople(String(new FormData(event.currentTarget).get("handle")), accountId);
    if (mine !== latest.current) return;
    setLooking(false);
    setAnswer(next);
  }
  /** Who was found, or is still looked for, belongs to the words that stood there. */
  function retype() {
    latest.current += 1;
    setLooking(false);
    setAnswer(null);
  }
  function sent(text: string) {
    form.current?.reset();
    setAnswer(null);
    setAsked(null);
    onDone(text);
  }

  if (!may && asked === null) return null;
  return (
    <section aria-labelledby="team-invite" className={`${CARD} grid gap-md`}>
      <h2 id="team-invite" className="font-serif text-subheading">Invite somebody</h2>
      <form ref={form} role="search" noValidate onSubmit={look} className="grid justify-items-start gap-md">
        <div className="w-full"><TextField id="invite" name="handle" problems={{ handle: failed === NOT_A_HANDLE ? failed : null }} label="Their handle" hint="The name that starts with @, or how it starts." autoComplete="off" enterKeyHint="search" onChange={retype} /></div>
        <PressButton ref={find} type="submit" busy={looking}>{looking ? "Looking…" : "Find"}</PressButton>
      </form>
      <p role="status" className={`empty:hidden ${answer && found.length === 0 && failed !== NOT_A_HANDLE ? RISK_NOTICE : "text-control text-ink-soft"}`}>{line}</p>
      {found.length === 0 ? null : (
        <ul ref={list} tabIndex={-1} aria-label="People found" className="divide-y divide-rule rounded-card border border-rule focus-ring">
          {found.map((person) => (
            <li key={person.memberId} className="flex flex-wrap items-center justify-between gap-md p-md">
              <PersonName person={person} />
              <PressButton aria-label={`Invite @${person.handle}`} onClick={() => setAsked(person)}>Invite</PressButton>
            </li>
          ))}
        </ul>
      )}
      {asked ? <InviteSheet key={asked.memberId} person={asked} pageId={pageId} accountId={accountId} onClose={(failed) => { setAsked(null); if (failed) onStale(); }} onDone={sent} /> : null}
    </section>
  );
}

function InviteSheet({ person, pageId, accountId, onClose, onDone }: { person: Found; pageId: string; accountId: string; onClose: (/** It may have arrived after all. */ failed: boolean) => void; onDone: (text: string) => void }) {
  const { send, busy, problem } = useProducerCommand(accountId);
  const close = () => onClose(problem !== null);
  const [role, setRole] = useState<ProducerRole>("writer");
  async function invite(event: FormEvent) {
    event.preventDefault();
    const result = await send({ kind: "invite", pageId, memberId: person.memberId, role });
    if (result) onDone(result.outcome === "done" ? `You invited @${person.handle}.` : `@${person.handle} is already on the team or invited.`);
  }
  return (
    <SafetySheet title="Invite this person?" notice={problem?.words ?? null} busy={busy !== null} onClose={close}>
      <form onSubmit={invite} className="grid gap-md">
        <p><PersonName person={person} /> sees that you sent it. They join only if they say yes.</p>
        <fieldset disabled={busy !== null}>
          <legend className="text-control font-semibold">What will they do?</legend>
          {[...PRODUCER_ROLES].reverse().map((one) => (
            <label key={one} className="flex min-h-11 items-start gap-sm py-xs text-control">
              <input type="radio" name="role" checked={role === one} onChange={() => setRole(one)} className="mt-0.5 size-5 shrink-0 focus-ring" />
              <span>{ROLE_WORDS[one].does}</span>
            </label>
          ))}
        </fieldset>
        {problem ? <><SheetProblem>{problem.words}</SheetProblem><WayOn code={problem.code} /></> : null}
        <div className="flex flex-wrap gap-xs">
          <PressButton type="submit" tone="primary" busy={busy !== null}>{busy ? "Sending…" : "Send invitation"}</PressButton>
          <PressButton disabled={busy !== null} onClick={close}>Not now</PressButton>
        </div>
      </form>
    </SafetySheet>
  );
}
