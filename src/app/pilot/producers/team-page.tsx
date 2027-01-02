"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { mayAct, type ProducerCommand, type ProducerRead } from "@/domains/pilot/producers/port";
import { REASONS } from "@/domains/pilot/safety/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RISK_NOTICE } from "../people/form-parts";
import { SaidLine } from "../people/use-me";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { HeldScreen } from "../setup/held-screen";
import { CARD } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { InvitePerson } from "./invite-person";
import { LeaveSheet, type Leaving } from "./leave-team";
import { MISSING, OwnProblem } from "./own-problem";
import { chatsHref, editHref, MANAGE, PersonName, producerHref, ROLE_WORDS, when } from "./producer-words";
import { TeamHistory } from "./team-history";
import { useFocusHome } from "./use-focus-home";
import { useOwnRead } from "./use-own-read";
import { useProducerCommand } from "./use-producer-command";
import { useSaid } from "./use-said";
import { WayOn } from "./way-on";
import { WhileSignedIn } from "./while-signed-in";

type Team = ProducerRead<"team">;
type Member = Team["members"][number];
type Invited = Team["invites"][number];

const BACK: [string, string] = [MANAGE, "Your producers"];

/** One page's team, for the people on it: who they are, who was asked to join, and what each of them did for the page. */
export function TeamPage({ id }: { /** Null when the address names no page. */ id: string | null }) {
  if (id === null) return <OwnProblem refused={MISSING} back={BACK} />;
  return (
    <WhileSignedIn why="Sign in to see this team.">
      {(accountId, check) => <Own key={accountId} id={id} accountId={accountId} check={check} />}
    </WhileSignedIn>
  );
}
const YoursLink = () => <Link href={MANAGE} onClick={guarded(MANAGE)} className={SECONDARY_LINK}>{BACK[1]}</Link>;

function Own({ id, accountId, check }: { id: string; accountId: string; check: number }) {
  const { value: team, refused, refresh, held, again } = useOwnRead<"team">({ view: "team", id }, accountId, check);
  const content = useSheetsAside(held);
  const { said, say } = useSaid();
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [left, setLeft] = useState(false);
  const done = (text: string) => { say(text); refresh(); };
  const place = team?.members.find(({ isMe }) => isMe);
  const mine: Leaving | null = team && place ? { pageId: id, placeId: place.placeId, name: team.page.name, role: team.role, onlyManager: team.role === "manager" && managersOf(team) === 1 } : null;
  const problem = refused ? <OwnProblem refused={refused} onRetry={refresh} back={BACK} /> : null;
  // The team is closed to somebody who left, so the page says that it worked and leads on. Nothing here is the team's any more.
  if (left) return <div className="grid justify-items-start gap-md"><SaidLine said={said} /><YoursLink /></div>;
  return (
    <div ref={content} tabIndex={-1} className="outline-none">
      {/* Somebody may be off the team by now, so each return to the page asks before it shows who is on it. */}
      <HeldScreen held={held} onRetry={refresh}>
        {team === null ? problem ?? <p role="status" className="text-control text-ink-soft">Loading…</p>
          : (
            <article className="grid gap-lg">
              <Top team={team} />
              {held ? null : problem}
              <SaidLine said={said} />
              <Members team={team} accountId={accountId} onDone={done} onStale={refresh} />
              <InvitePerson may={team.role === "manager" && !team.hiddenFor} pageId={id} accountId={accountId} onDone={done} onStale={refresh} />
              <TeamHistory pageId={id} pageHidden={team.hiddenFor !== null} accountId={accountId} check={`${check} ${again}`} />
              <div><PressButton onClick={() => setLeaving(mine)}>Leave the team</PressButton></div>
            </article>
          )}
        {leaving ? (
          <LeaveSheet
            opened={leaving} now={refused?.code === "PRODUCER_NOT_ON_TEAM" || refused?.code === "PRODUCER_NOT_FOUND" ? null : mine ?? leaving} accountId={accountId} onStale={refresh} onClose={() => setLeaving(null)}
            onLeft={() => { say(`You left the team of ${leaving.name}.`); setLeaving(null); setLeft(true); }}
          />
        ) : null}
      </HeldScreen>
    </div>
  );
}

function Top({ team: { page, hiddenFor, role } }: { team: Team }) {
  const manager = role === "manager";
  const { pageId } = page;
  return (
    <>
      <header>
        <h2 className="font-serif text-heading-sm wrap-anywhere">{page.name}</h2>
        <p className="mt-xs text-control text-ink-soft">You are {ROLE_WORDS[role].a}. {ROLE_WORDS[role].does}</p>
        <div className="mt-md flex flex-wrap gap-xs">
          {manager ? <Link href={editHref(pageId)} onClick={guarded(editHref(pageId))} className={SECONDARY_LINK}>Change the page</Link> : null}
          <Link href={producerHref(pageId)} onClick={guarded(producerHref(pageId))} className={SECONDARY_LINK}>See the page</Link>
          {mayAct(role, "message") ? <Link href={chatsHref(pageId)} onClick={guarded(chatsHref(pageId))} className={SECONDARY_LINK}>Read messages</Link> : null}
          {mayAct(role, "teach") && !hiddenFor ? <Link href="/pilot/learn" onClick={guarded("/pilot/learn")} className={SECONDARY_LINK}>Write a lesson</Link> : null}
          <YoursLink />
        </div>
      </header>
      {hiddenFor ? (
        <p className={RISK_NOTICE}>
          A moderator hid this page. The reason: {REASONS[hiddenFor]}. Until it is restored, only its team sees it, nobody can write to it or read its lessons, and nobody can join.{manager ? " You can still change it." : ""}
        </p>
      ) : null}
    </>
  );
}

const managersOf = (team: Team) => team.members.filter(({ role }) => role === "manager").length;

type Place = { kind: "member"; row: Member } | { kind: "invite"; row: Invited };

function Members({ team, accountId, onDone, onStale }: { team: Team; accountId: string; onDone: (text: string) => void; onStale: () => void }) {
  const [asked, setAsked] = useState<Place | null>(null);
  const manager = team.role === "manager";
  const onlyManager = managersOf(team) === 1;
  const title = useRef<HTMLHeadingElement>(null);
  const keepFocus = useFocusHome(() => title.current);
  return (
    <section aria-labelledby="team-people" onFocusCapture={keepFocus} className={CARD}>
      <h2 id="team-people" ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">Team</h2>
      <p className="mt-xs text-control text-ink-soft">Readers see the page’s name and not this list.</p>
      <ul className="mt-sm divide-y divide-rule">
        {team.members.map((row) => (
          <Row
            key={row.memberId} who={<><PersonName person={row.person} />{row.isMe ? " (you)" : ""}</>} what={`${capital(ROLE_WORDS[row.role].a)}. On the team since ${when(row.since)}`}
            action={manager && !(row.isMe && onlyManager) ? "Change" : null} label={`Change what ${plainName(row.person)} does on the team`} onAsk={() => setAsked({ kind: "member", row })}
          />
        ))}
        {team.invites.map((row) => (
          <Row
            key={row.memberId} who={<PersonName person={row.person} />} what={`Invited as ${ROLE_WORDS[row.role].a} ${when(row.at)}`}
            action={manager ? "Take back" : null} label={`Take back the invitation of ${plainName(row.person)}`} onAsk={() => setAsked({ kind: "invite", row })}
          />
        ))}
      </ul>
      {asked ? (
        <PlaceSheet
          key={idOf(asked)} pageId={team.page.pageId} opened={asked} now={placeNow(team, asked)} accountId={accountId}
          onStale={onStale} onClose={() => setAsked(null)} onDone={(text) => { setAsked(null); onDone(text); }}
        />
      ) : null}
    </section>
  );
}
/** Somebody who left and came back, or was asked again, has another place or invitation than the one that was opened. */
const idOf = (place: Place) => (place.kind === "member" ? place.row.placeId : place.row.inviteId);
function placeNow({ members, invites }: Team, opened: Place): Place | null {
  const places: Place[] = opened.kind === "member" ? members.map((row) => ({ kind: "member", row })) : invites.map((row) => ({ kind: "invite", row }));
  return places.find((one) => idOf(one) === idOf(opened)) ?? null;
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plainName = (person: Member["person"]) => (person.state === "member" ? `@${person.handle}` : person.state === "hidden" ? "somebody whose name is hidden" : "a former member");

function Row({ who, what, action, label, onAsk }: { who: ReactNode; what: string; action: string | null; label: string; onAsk: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-md py-md">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-body-lg">{who}</p>
        <p className="text-control text-ink-soft">{what}</p>
      </div>
      {action ? <PressButton aria-label={label} onClick={onAsk}>{action}</PressButton> : null}
    </li>
  );
}

function PlaceSheet({ pageId, opened, now, accountId, onStale, onClose, onDone }: {
  pageId: string; opened: Place; /** As the team has it now. Null once it is gone. */ now: Place | null; accountId: string;
  /** The team may have changed. */ onStale: () => void; onClose: () => void; onDone: (text: string) => void;
}) {
  const { send, busy, problem } = useProducerCommand(accountId);
  const place = now ?? opened;
  const { person, memberId, role } = place.row;
  const act = async (command: ProducerCommand, text: string) => { if (await send(command)) onDone(text); else onStale(); };
  const isMe = place.kind === "member" && place.row.isMe;
  const other = role === "manager" ? "writer" : "manager";
  if (now === null && busy === null) {
    return (
      <SafetySheet title={place.kind === "invite" ? "This invitation is gone" : "Not on the team any more"} onClose={onClose}>
        <p>{place.kind === "invite" ? <>The invitation of <PersonName person={person} /> was answered or taken back meanwhile.</> : <><PersonName person={person} /> left or was removed meanwhile.</>} The list shows how it is now.</p>
        <div><PressButton onClick={onClose}>Close</PressButton></div>
      </SafetySheet>
    );
  }
  // The buttons follow the role, so after a lost answer the same button would undo what was sent.
  if (place.kind === "member" && role !== opened.row.role && busy === null) {
    return (
      <SafetySheet title="The role has changed" onClose={onClose}>
        <p>{isMe ? "You are" : <><PersonName person={person} /> is</>} {ROLE_WORDS[role].a} now.</p>
        <div><PressButton onClick={onClose}>Close</PressButton></div>
      </SafetySheet>
    );
  }
  return (
    // A press right after something on the sheet has changed does nothing.
    <SafetySheet title={place.kind === "invite" ? "Take this invitation back?" : isMe ? "What you do on the team" : "What they do on the team"} notice={`${role} ${problem?.words}`} busy={busy !== null} onClose={onClose}>
      <p><PersonName person={person} /> {place.kind === "invite" ? "was asked to join as" : "is"} {ROLE_WORDS[role].a}.</p>
      {place.kind === "invite" ? null : <p className="text-control text-ink-soft">{ROLE_WORDS[other].does}{isMe ? " Only another manager can make you a manager again." : ""}</p>}
      {place.kind === "invite" || isMe ? null : <p className="text-control text-ink-soft">Somebody you remove can’t act for the page any more, starting now. What they wrote on the page stays.</p>}
      {place.kind === "member" && role === "manager" ? <p className="text-control text-ink-soft">Invitations that {isMe ? "you" : "they"} sent and nobody has answered end too.</p> : null}
      {problem ? <><SheetProblem>{problem.words}</SheetProblem><WayOn code={problem.code} /></> : null}
      <div className="flex flex-wrap gap-xs">
        {place.kind === "invite" ? (
          <PressButton tone="primary" busy={busy !== null} onClick={() => act({ kind: "withdraw_invite", pageId, memberId, inviteId: place.row.inviteId }, "You took the invitation back.")}>Take it back</PressButton>
        ) : (
          <>
            <PressButton busy={busy?.kind === "set_role"} disabled={busy !== null} onClick={() => act({ kind: "set_role", pageId, memberId, placeId: place.row.placeId, role: other }, isMe ? "You are a writer now." : `Done. They are ${ROLE_WORDS[other].a} now.`)}>
              {isMe ? "Make me a writer" : `Make them ${ROLE_WORDS[other].a}`}
            </PressButton>
            {isMe ? null : <PressButton tone="danger" busy={busy?.kind === "remove_member"} disabled={busy !== null} onClick={() => act({ kind: "remove_member", pageId, memberId, placeId: place.row.placeId }, "They are off the team.")}>Remove from the team</PressButton>}
          </>
        )}
        <PressButton disabled={busy !== null} onClick={onClose}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}
