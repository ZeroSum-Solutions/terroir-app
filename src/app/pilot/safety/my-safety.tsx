"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { ITEM_KINDS, REASONS, type SafetyRead } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { HeldPeople } from "./held-people";
import { readSafety, type Refused } from "./safety-api";
import { SafetyList } from "./safety-list";
import { because, noticeWords, OUTCOMES, suspensionWords, when } from "./safety-words";
import { useSafetyPages } from "./use-safety-pages";

/** The signed-in person's own blocks, mutes, reports, and what moderators decided about them. */
export function MySafety() {
  const { state, reload } = useSignedInAccount();
  const [checked, setChecked] = useState<{ state: typeof state; count: number }>({ state, count: 0 });
  // Each time the server names the account again, everything below is read again too.
  if (state.kind === "ready" && checked.state !== state) setChecked({ state, count: checked.count + 1 });
  const known = heldAccount(state);

  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">Sign in to see who you blocked and what you reported.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (state.kind === "unavailable") return <Failed words="We can’t show which account is signed in right now." onRetry={reload} />;
  if (known === null) return <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return (
    <HeldScreen held={state.kind === "loading" ? { message: null } : null} onRetry={reload}>
      <Mine key={known.accountId} accountId={known.accountId} check={checked.count} />
    </HeldScreen>
  );
}

function Failed({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className={`${CARD} grid justify-items-start gap-md`}>
      <p role="alert" className="text-control">{words}</p>
      <PressButton onClick={onRetry}>Try again</PressButton>
    </div>
  );
}

function Mine({ accountId, check }: { accountId: string; check: number }) {
  const [standing, setStanding] = useState<SafetyRead<"standing"> | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [again, setAgain] = useState(0);

  // First, so that a person who can't use this part yet reads that once and not once for each list.
  useEffect(() => {
    const stop = new AbortController();
    void readSafety({ view: "standing" }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      if (sent.ok) setStanding(sent.value);
      else if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
      setRefused(sent.ok ? null : sent);
    }, () => undefined);
    return () => stop.abort();
  }, [accountId, check, again]);

  if (refused?.code === "PEOPLE_NOT_JOINED") {
    return (
      <section className={CARD}>
        <p className="text-control">{refused.words}</p>
        <Link href="/pilot/people/join" className={`mt-md ${PRIMARY_LINK}`}>Join</Link>
      </section>
    );
  }
  if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  if (refused && standing === null) return <Failed words={refused.words} onRetry={() => { setRefused(null); setAgain((value) => value + 1); }} />;
  if (standing === null) return <p role="status" className="text-control text-ink-soft">Loading…</p>;
  return (
    <div className="grid gap-lg">
      {standing.suspension ? (
        <section className="rounded-card border border-risk-ink bg-risk-wash p-md text-control text-risk-ink">
          <h2 className="font-semibold">{suspensionWords(standing.suspension)}</h2>
          <p className="mt-xs">{because(standing.suspension.rule)} You can still read, export your data and leave.</p>
        </section>
      ) : null}
      <HeldPeople view="blocks" accountId={accountId} check={check} />
      <HeldPeople view="mutes" accountId={accountId} check={check} />
      <Reports accountId={accountId} check={check} />
      <Notices accountId={accountId} check={check} />
    </div>
  );
}

function Reports({ accountId, check }: { accountId: string; check: number }) {
  const list = useSafetyPages("reports", accountId, check);
  return (
    <SafetyList
      title="Your reports" about="What you reported, and what came of it." empty="You haven’t reported anything." older="Show earlier reports"
      list={list} rowKey={(row) => row.reportId}
    >
      {(row) => (
        <>
          <p className="font-medium">A {ITEM_KINDS[row.kind]}: {REASONS[row.reason].toLowerCase()}</p>
          {row.note === null ? null : <p className="mt-xs whitespace-pre-line wrap-anywhere">“{row.note}”</p>}
          <p className="mt-xs">{OUTCOMES[row.outcome]}</p>
          <p className="text-ink-soft">Reported {when(row.at)}{row.decidedAt === null ? "" : `. Closed ${when(row.decidedAt)}`}</p>
        </>
      )}
    </SafetyList>
  );
}

function Notices({ accountId, check }: { accountId: string; check: number }) {
  const list = useSafetyPages("notices", accountId, check);
  return (
    <SafetyList
      title="Decisions about you" about="If a moderator hides something of yours, warns you or suspends you, it is listed here." empty="There are none."
      older="Show earlier decisions" list={list} rowKey={(row) => row.decisionId}
    >
      {(row) => (
        <>
          <p className="font-medium">{noticeWords(row)}</p>
          {row.rule === null ? null : <p className="mt-xs">{because(row.rule)}</p>}
          <p className="text-ink-soft">Decided {when(row.at)}</p>
        </>
      )}
    </SafetyList>
  );
}
