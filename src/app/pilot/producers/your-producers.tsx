"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { ProducerRead } from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { SaidLine } from "../people/use-me";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { CARD } from "../setup/setup-api";
import { LeaveSheet } from "./leave-team";
import { OwnProblem } from "./own-problem";
import { ProducerList } from "./producer-list";
import { CLAIM_WORDS, manageHref, PersonName, producerHref, ROLE_WORDS, when } from "./producer-words";
import { useFocusHome } from "./use-focus-home";
import { useOwnRead } from "./use-own-read";
import { useProducerCommand } from "./use-producer-command";
import { useProducerList } from "./use-producer-list";
import { useSaid } from "./use-said";
import { WayOn } from "./way-on";
import { WhileSignedIn } from "./while-signed-in";

type Invite = ProducerRead<"my_invites">["rows"][number];
type Team = ProducerRead<"mine">["teams"][number];
type PageName = Invite["page"];
const nameOf = (page: PageName) => (page.state === "page" ? page.name : "A page that a moderator hid");

/** The pages this person helps to run, the invitations that wait for their answer, and their claims. */
export function YourProducers() {
  return (
    <WhileSignedIn why="Sign in to see the producer pages you help to run.">
      {(accountId, check) => <Own key={accountId} accountId={accountId} check={check} />}
    </WhileSignedIn>
  );
}

function Own({ accountId, check }: { accountId: string; check: number }) {
  const { value: mine, refused, refresh, again } = useOwnRead<"mine">({ view: "mine" }, accountId, check);
  const [leaving, setLeaving] = useState<Team | null>(null);
  const { said, say, unsay } = useSaid();
  const done = (text: string) => { say(text); refresh(); };
  const teams = useRef<HTMLHeadingElement>(null);
  const keepFocus = useFocusHome(() => teams.current);

  const problem = refused ? <OwnProblem refused={refused} onRetry={refresh} /> : null;
  if (mine === null) return problem ?? <p role="status" className="text-control text-ink-soft">Loading…</p>;
  return (
    <div onFocusCapture={keepFocus} className="grid gap-lg">
      {problem}
      <SaidLine said={said} />
      <Invites accountId={accountId} check={`${check} ${again}`} home={() => teams.current} onAsk={unsay} onDone={done} onStale={refresh} />
      <section aria-labelledby="own-teams" className={CARD}>
        <h2 id="own-teams" ref={teams} tabIndex={-1} className="font-serif text-subheading outline-none">Your teams</h2>
        {mine.teams.length === 0 ? <p className="mt-xs text-control text-ink-soft">You don’t run a producer page yet. Open a producer to claim it.</p> : (
          <ul className="mt-sm divide-y divide-rule">
            {mine.teams.map((team) => {
              const { pageId, name, role, hiddenFor } = team;
              return (
                <li key={pageId} className="flex flex-wrap items-center justify-between gap-x-md gap-y-xs py-sm">
                  <Link href={manageHref(pageId)} onClick={guarded(manageHref(pageId))} className="grid min-h-14 min-w-0 flex-1 basis-48 content-center rounded-card focus-ring hover:bg-surface-raised">
                    <span className="text-body-lg font-semibold wrap-anywhere">{name}</span>
                    <span className="text-control text-ink-soft">You are {ROLE_WORDS[role].a}.{hiddenFor ? " A moderator hid this page." : ""}</span>
                  </Link>
                  {/* Here too, because the team's own page is refused to somebody whose age answer ran out. */}
                  <PressButton aria-label={`Leave the team of ${name}`} onClick={() => { unsay(); setLeaving(team); }}>Leave the team</PressButton>
                </li>
              );
            })}
          </ul>
        )}
        <Link href="/pilot/producers" onClick={guarded("/pilot/producers")} className={`mt-md ${SECONDARY_LINK}`}>All producers</Link>
      </section>
      <Claims accountId={accountId} check={`${check} ${again}`} onDone={done} onStale={refresh} />
      {leaving ? (
        <LeaveSheet
          key={leaving.pageId} opened={leaving} now={mine.teams.find(({ pageId }) => pageId === leaving.pageId) ?? null} accountId={accountId} onStale={refresh}
          onClose={() => setLeaving(null)} onLeft={() => { setLeaving(null); done(`You left the team of ${leaving.name}.`); }}
        />
      ) : null}
    </div>
  );
}

type ListProps = { accountId: string; check: string; onDone: (text: string) => void; /** The list may be old. */ onStale: () => void };

/** Nothing at all while nobody asks. */
function Invites({ accountId, check, home, onAsk, onDone, onStale }: ListProps & { /** Where the person goes on once the button they pressed is gone. */ home: () => HTMLElement | null; onAsk: () => void }) {
  const keepFocus = useFocusHome(home);
  const { rows, ...list } = useProducerList<"my_invites">({ view: "my_invites" }, { accountId, check });
  const [asked, setAsked] = useState<Invite | null>(null);
  // One that isn't in the rows may be further down, and the answer to it says so.
  const now = rows?.find(({ inviteId }) => inviteId === asked?.inviteId) ?? (list.more ? asked : null);
  return (
    <>
      {rows?.length || list.problem ? (
        <section aria-labelledby="own-invites" onFocusCapture={keepFocus} className={CARD}>
          <h2 id="own-invites" className="mb-md font-serif text-subheading">Invitations</h2>
          <ProducerList rows={rows} list={list} rowKey={(invite) => invite.inviteId} empty={null}>
            {(invite) => (
              <div className="flex flex-wrap items-center justify-between gap-md p-md">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-body-lg font-semibold wrap-anywhere">{nameOf(invite.page)}</p>
                  <p className="text-control">As {ROLE_WORDS[invite.role].a}, from <PersonName person={invite.by} /></p>
                </div>
                <PressButton aria-label={`Answer the invitation: ${nameOf(invite.page)}`} onClick={() => { onAsk(); setAsked(invite); }}>Answer</PressButton>
              </div>
            )}
          </ProducerList>
        </section>
      ) : null}
      {asked && rows ? (
        <AnswerSheet key={asked.inviteId} opened={asked} now={now} accountId={accountId} onStale={onStale} onClose={() => setAsked(null)} onDone={(text) => { setAsked(null); onDone(text); }} />
      ) : null}
    </>
  );
}

function AnswerSheet({ opened, now, accountId, onStale, onClose, onDone }: {
  opened: Invite; /** As the list has it now. Null once it is gone, also when another one took its place. */ now: Invite | null; accountId: string;
  /** The list may be old. */ onStale: () => void; onClose: () => void; onDone: (text: string) => void;
}) {
  const { send, busy, problem } = useProducerCommand(accountId);
  const { page, role } = now ?? opened;
  const name = nameOf(page), hidden = page.state === "hidden_page";
  const joining = busy?.kind === "answer_invite" && busy.accept;
  async function answer(accept: boolean) {
    const result = await send({ kind: "answer_invite", pageId: page.pageId, inviteId: opened.inviteId, accept });
    if (result) onDone(accept ? `You are on the team of ${name} now.` : "You said no to the invitation.");
    else onStale();
  }
  if (now === null && busy === null) {
    return (
      <SafetySheet title="This invitation is gone" onClose={onClose}>
        <p className="wrap-anywhere">The invitation of {name} was answered or taken back meanwhile. The list shows how it is now.</p>
        <div><PressButton onClick={onClose}>Close</PressButton></div>
      </SafetySheet>
    );
  }
  return (
    // A press right after the role on the sheet has changed does nothing.
    <SafetySheet title="Join this team?" notice={`${role} ${hidden} ${problem?.words}`} busy={busy !== null} onClose={onClose}>
      {hidden ? <p>A moderator hid this page, so you can’t join its team now. You can still say no.</p> : (
        <>
          <p className="wrap-anywhere">You would be {ROLE_WORDS[role].a} of <b className="font-semibold">{name}</b>. {ROLE_WORDS[role].does}</p>
          <ul className="grid list-disc gap-xs pl-md text-control text-ink-soft">
            <li>The team sees your name and what you do for the page. Readers never see who is on it.</li>
          </ul>
        </>
      )}
      <p className="text-control text-ink-soft">If you say no, the team sees that the invitation is gone.</p>
      {problem ? <><SheetProblem>{problem.words}</SheetProblem><WayOn code={problem.code} /></> : null}
      <div className="flex flex-wrap gap-xs">
        {hidden ? null : <PressButton tone="primary" busy={joining} disabled={busy !== null} onClick={() => answer(true)}>{joining ? "Joining…" : "Join the team"}</PressButton>}
        <PressButton busy={busy !== null && !joining} disabled={busy !== null} onClick={() => answer(false)}>Say no</PressButton>
        <PressButton disabled={busy !== null} onClick={onClose}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}

function Claims({ accountId, check, onDone, onStale }: ListProps) {
  const { rows, ...list } = useProducerList<"my_claims">({ view: "my_claims" }, { accountId, check });
  const { send, busy, problem } = useProducerCommand(accountId);
  /** The claim that was taken back last. A page can stand here with several. */
  const [pressed, setPressed] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const keepFocus = useFocusHome(() => title.current);
  async function takeBack(claimId: string, pageId: string) {
    setPressed(claimId);
    if (await send({ kind: "withdraw_claim", pageId, claimId })) onDone("You took your claim back.");
    // A moderator may have answered it meanwhile.
    else onStale();
  }
  return (
    <section aria-labelledby="own-claims" onFocusCapture={keepFocus} className={CARD}>
      <h2 id="own-claims" ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">Your claims</h2>
      <p className="mt-xs mb-md text-control text-ink-soft">The pages you said you work for, and what a moderator answered.</p>
      <ProducerList rows={rows} list={list} rowKey={(claim) => claim.claimId} empty={<p className="text-control">You haven’t claimed a page.</p>}>
        {({ claimId, page, state, statement, at, decidedAt }) => (
          <div className="grid justify-items-start gap-xs p-md">
            <h3 className="text-body-lg font-semibold wrap-anywhere">
              {page.state === "page" ? <Link href={producerHref(page.pageId)} onClick={guarded(producerHref(page.pageId))} className="inline-flex min-h-11 min-w-11 items-center underline focus-ring">{page.name}</Link> : nameOf(page)}
            </h3>
            <p className="text-control">{CLAIM_WORDS[state]}</p>
            <p className="text-control whitespace-pre-line text-ink-soft wrap-anywhere">“{statement}”</p>
            <p className="text-control text-ink-soft">Sent {when(at)}{decidedAt === null ? "" : `. Answered ${when(decidedAt)}`}</p>
            {/* Once the list shows what became of it, nobody has to send it again. */}
            {problem && pressed === claimId && (state === "waiting" || problem.code !== "unknown") ? <SheetProblem>{problem.words}</SheetProblem> : null}
            {state === "waiting" ? <PressButton busy={busy !== null && pressed === claimId} disabled={busy !== null} aria-label={`Take it back: your claim on ${nameOf(page)}`} onClick={() => takeBack(claimId, page.pageId)}>Take it back</PressButton> : null}
          </div>
        )}
      </ProducerList>
    </section>
  );
}
