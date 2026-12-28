"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { RISK_NOTICE } from "../people/form-parts";
import { SaidLine } from "../people/use-me";
import { focusIsFree } from "../safety/free-focus";
import safety from "../safety/safety.module.css";
import { useSessionRevision } from "../setup/setup-api";
import { DecideSheet, EndSheet } from "./claim-decisions";
import { OwnProblem } from "./own-problem";
import { ProducerList } from "./producer-list";
import { claimsHref, MANAGE, PersonName, placeWords, producerHref, ROLE_WORDS, Statement, when, type ClaimRow, type ClaimsState } from "./producer-words";
import { useFocusHome } from "./use-focus-home";
import { useProducerList } from "./use-producer-list";
import { useSaid } from "./use-said";
import { WhileSignedIn } from "./while-signed-in";

/** An empty list says no more than that: a moderator never gets the claims on a page they are a party to. */
const LISTS: Record<ClaimsState, { label: string; empty: string }> = {
  waiting: { label: "Waiting", empty: "No waiting claim to show here." },
  accepted: { label: "Running", empty: "No running team to show here." },
  past: { label: "Past", empty: "No past claim to show here." },
};
/** What became of a claim, said to a moderator. */
const BECAME: Record<ClaimRow["state"], string> = {
  waiting: "It waits for a moderator.", accepted: "It was accepted, and its team runs the page now.", declined: "It was declined.",
  closed: "It closed, because another claim was accepted.", withdrawn: "The person took it back.",
  ended: "It was accepted, and its team has ended.", taken_away: "It was false, and what its team wrote on the page is gone.",
};

/** For moderators: who says they work for a producer, which claims run a page, and what was decided. The server decides who may read it. */
export function ClaimsDesk({ state, of }: { state: ClaimsState; /** Only the claims on this page. */ of: string | null }) {
  const { changes } = useSessionRevision();
  const [kept, setKept] = useState<{ owner: string; notes: Notes }>({ owner: "", notes: {} });
  return (
    <WhileSignedIn why="Sign in to open the claims.">
      {(accountId, check) => {
        const owner = `${accountId} ${changes}`;
        return <Claims key={accountId} state={state} of={of} accountId={accountId} check={check} notes={kept.owner === owner ? kept.notes : {}} onNotes={(notes) => setKept({ owner, notes })} />;
      }}
    </WhileSignedIn>
  );
}
/**
 * What a moderator wrote for each claim. It outlives the sheet, the list and a check of who is here that gets no answer, so
 * only a decision ends it. The state is in the key: a reason for a yes is none to end the team.
 */
type Notes = Record<string, string>;
type Kept = { notes: Notes; onNotes: (notes: Notes) => void };
const noteKey = ({ state, claimId }: ClaimRow) => `${state} ${claimId}`;

function Claims({ state, of, accountId, check, ...kept }: { state: ClaimsState; of: string | null; accountId: string; check: number } & Kept) {
  const [again, setAgain] = useState(0);
  const { rows, ...list } = useProducerList<"claims">({ view: "claims", state, ...(of === null ? {} : { pageId: of }) }, { accountId, check: `${check} ${again}` });
  const nav = useRef<HTMLElement>(null), stood = useRef(of);
  // The link to one page's claims, or back to all of them, is gone after the press. The links above the list stay.
  useEffect(() => {
    if (stood.current !== of && focusIsFree(null, nav.current)) nav.current?.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
    stood.current = of;
  }, [of]);

  if (rows === null && list.problem && list.problem.code !== "unknown") {
    return <OwnProblem refused={list.problem} onRetry={list.tryAgain} back={[MANAGE, "Your producers"]} />;
  }
  return (
    <div className="grid gap-md">
      <nav ref={nav} aria-label="Claims" className="flex flex-wrap gap-xs">
        {(Object.keys(LISTS) as ClaimsState[]).map((key) => (
          <Link
            key={key} href={claimsHref(key, of)} onClick={guarded(claimsHref(key, of))} aria-current={key === state ? "page" : undefined}
            className={`${safety.choice} inline-flex min-h-11 items-center rounded-pill border border-rule-strong px-md text-control font-semibold focus-ring aria-[current]:bg-surface-inverse aria-[current]:text-on-inverse`}
          >
            {LISTS[key].label}
          </Link>
        ))}
      </nav>
      {of === null ? null : (
        <p className="text-control">Only the claims on one page. <Link href={claimsHref(state, null)} onClick={guarded(claimsHref(state, null))} className="inline-flex min-h-11 items-center font-semibold underline focus-ring">Show all pages</Link></p>
      )}
      <Listed
        key={`${state} ${of}`} rows={list.old ? null : rows} list={list} empty={LISTS[state].empty}
        {...kept} single={of !== null} accountId={accountId} refresh={() => setAgain((count) => count + 1)}
        home={() => nav.current?.querySelector<HTMLElement>("[aria-current]")}
      />
    </div>
  );
}

/** The rows of one list, and the sheet for the claim that was pressed on it. */
function Listed({ rows, list, empty, single, accountId, refresh, home, notes, onNotes }: Kept & {
  rows: ClaimRow[] | null; list: Omit<ReturnType<typeof useProducerList>, "rows">; empty: string; single: boolean; accountId: string; refresh: () => void;
  /** Where the focus goes when the claim that had it is gone. */ home: () => HTMLElement | null | undefined;
}) {
  const [asked, setAsked] = useState<ClaimRow | null>(null);
  const keepFocus = useFocusHome(home);
  const { said, say, unsay } = useSaid();
  /** The claim as it is now. One that isn't in the rows may stand further down, where nobody has read yet. The waiting list only grows at its end. */
  const now = (id: string) => rows?.find(({ claimId }) => claimId === id) ?? (list.more && asked?.state !== "waiting" ? asked : null);
  const Sheet = asked?.state === "waiting" ? DecideSheet : EndSheet;
  return (
    <div onFocusCapture={keepFocus} className="grid gap-md">
      <SaidLine said={said} />
      <ProducerList rows={rows} list={list} rowKey={(claim) => claim.claimId} empty={<p className="text-control">{empty}</p>}>
        {(claim) => <Claim claim={claim} single={single} onAsk={() => { unsay(); setAsked(claim); }} />}
      </ProducerList>
      {asked ? (
        <Sheet
          key={asked.claimId} opened={asked} now={now(asked.claimId)} accountId={accountId} onStale={refresh}
          note={notes[noteKey(asked)] ?? ""} onNote={(text) => onNotes({ ...notes, [noteKey(asked)]: text })}
          onClose={() => setAsked(null)} onDone={(text) => { setAsked(null); say(text); refresh(); }}
        />
      ) : null}
    </div>
  );
}

const ACTION: Partial<Record<ClaimRow["state"], string>> = { waiting: "Decide", accepted: "End the team", ended: "Take it away" };

function Claim({ claim, single, onAsk }: { claim: ClaimRow; single: boolean; onAsk: () => void }) {
  const { page, hidden, person, state, at, decidedAt, team, statement, note, refusedBefore, claimsMade, othersWaiting } = claim;
  const action = ACTION[state];
  const only = claimsHref(state === "waiting" || state === "accepted" ? state : "past", page.pageId);
  return (
    <div className="grid justify-items-start gap-xs p-md text-control">
      <div>
        <h2 className="text-body-lg font-semibold wrap-anywhere">
          {hidden ? page.name : <Link href={producerHref(page.pageId)} onClick={guarded(producerHref(page.pageId))} className="inline-flex min-h-11 min-w-11 items-center underline focus-ring">{page.name}</Link>}
        </h2>
        <p className="text-ink-soft wrap-anywhere">{placeWords(page)}</p>
      </div>
      {hidden ? <p>A moderator hid this page.</p> : null}
      <p><PersonName person={person} /></p>
      <Statement text={statement} />
      {refusedBefore > 0 ? <p className={RISK_NOTICE}>{refusedBefore === 1 ? "1 other claim of this person was" : `${refusedBefore} other claims of this person were`} declined or taken away.</p> : null}
      {team ? <p>{team.claimantRole ? `This person is ${ROLE_WORDS[team.claimantRole].a} now.` : "This person is not on the team any more."}{team.managed ? "" : " No manager of this team can act now."}</p> : null}
      {state === "waiting" ? null : <p>{BECAME[state]}</p>}
      {note === null ? null : <p className="whitespace-pre-line wrap-anywhere">A moderator’s note: “{note}”</p>}
      <p className="text-ink-soft">Sent {when(at)}{decidedAt === null ? "" : `. Answered ${when(decidedAt)}`}</p>
      {othersWaiting > 0 ? <p>{othersWaiting === 1 ? "1 other claim waits" : `${othersWaiting} other claims wait`} for this page.</p> : null}
      {single || claimsMade === 1 ? null : (
        <Link href={only} onClick={guarded(only)} className="inline-flex min-h-11 items-center underline focus-ring">Show only this page’s claims</Link>
      )}
      {action ? <PressButton aria-label={`${action}: ${page.name}, ${person.state === "member" ? `@${person.handle}` : "a person without a name"}`} onClick={onAsk}>{action}</PressButton> : null}
    </div>
  );
}
