"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { MyMembership, PersonPage } from "@/domains/pilot/people/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";
import { FollowButton } from "../feed/follow-button";
import { PersonPanel as Messages } from "../inbox/person-panel";
import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import styles from "../service/pilot-flow.module.css";
import { HeldScreen, mayPass } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { PanelBoundary } from "../shell/panel-boundary";
import { PersonPanels } from "../shell/person-panels";
import { FailedRead } from "./failed-read";
import type { Refused } from "./form-parts";
import { readPerson, signInTo } from "./people-api";
import { useMe, whileUnknown } from "./use-me";

const PEOPLE = "/pilot/people", ME = "/pilot/people/me", JOIN = "/pilot/people/join", SAFETY = "/pilot/safety", ACCOUNT = "/pilot/account";
/** The server answers an account that is turned off as it answers a visitor. */
type Reader = Extract<ReturnType<typeof useMe>["state"], { kind: "visitor" | "turned-off" | "signed-in" }>;

/** One person's page, for a visitor too. The server decides what the reader gets, and this shows that and no more. A null `id` is a broken link. */
export function PersonClient({ id }: { id: string | null }) {
  const page = useMe();
  const { state } = page;
  // Another person starts afresh. Another reader does too, because the page goes away until it is known who they are.
  if (state.kind === "visitor" || state.kind === "turned-off") return <Person key={id} id={id} reader={state} />;
  if (state.kind !== "signed-in") return <><Head name="Profile" />{whileUnknown(page)}</>;
  return <HeldScreen held={page.held} onRetry={page.checkAgain}><Person key={id} id={id} reader={state} /></HeldScreen>;
}

function Head({ name, children }: { name: string; children?: ReactNode }) {
  return <header className={styles.pageHead}><h1 className="font-serif wrap-anywhere">{name}</h1>{children}</header>;
}

/** `reader` is new after each check of who is here, and the page is read again with it. */
function Person({ id, reader }: { id: string | null; reader: Reader }) {
  const [shown, setShown] = useState<PersonPage | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [again, setAgain] = useState(0);
  const router = useRouter();
  const me: MyMembership | null = reader.kind === "signed-in" ? reader.me : null;

  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController();
    void readPerson(id, controller.signal).then((sent) => {
      if (controller.signal.aborted) return;
      if (sent.ok) { setShown(sent.data); setRefused(null); setBlocked(false); return; }
      if (sent.status === 401 && reader.kind === "signed-in") { recheckAccount(); return; }
      // No answer keeps what is on screen, and with it anything typed there. A refusal ends it.
      if (!mayPass(sent)) setShown(null);
      // Before the age answer the age page opens, and it comes back here.
      setRefused(askForAge(sent.code, router) ? null : sent);
    });
    return () => controller.abort();
  }, [id, reader, again, router]);

  if (blocked) return <Blocked />;
  if (id === null || refused?.code === "PEOPLE_NOT_FOUND") return <NotFound id={id} reader={reader} />;
  const failed = refused ? <FailedRead refused={refused} page={`${PEOPLE}?id=${id}`} onRetry={() => setAgain((value) => value + 1)} /> : null;
  if (!shown) return <><Head name="Profile" />{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;

  const { person, isMe, relation, detail } = shown, accountId = me?.accountId ?? null;
  return (
    <>
      <Head name={person.displayName}>
        <p>@{person.handle}</p>
        {relation?.followsMe === "yes" ? <p>Follows you</p> : null}
      </Head>
      <div className="grid gap-lg text-control">
        {failed}
        {relation?.followsMe === "requested" ? (
          <div className="grid justify-items-start gap-xs">
            <p>They asked to follow you.</p>
            <Link href={PEOPLE} onClick={guarded(PEOPLE)} className={SECONDARY_LINK}>Answer in your requests</Link>
          </div>
        ) : null}
        {isMe ? (
          <div className="grid justify-items-start gap-xs">
            <p>This is your own page. You choose who can see it on Your profile.</p>
            <Link href={ME} onClick={guarded(ME)} className={SECONDARY_LINK}>Your profile</Link>
          </div>
        ) : me?.state === "not_joined" ? (
          <div className="grid justify-items-start gap-xs">
            <p>Join Terroir to follow people.</p>
            <Link href={JOIN} onClick={guarded(JOIN)} className={SECONDARY_LINK}>Join Terroir</Link>
          </div>
        ) : reader.kind === "turned-off" ? (
          <div className="grid justify-items-start gap-xs">
            <p>Your account is turned off, so you see what everyone sees. To use another account, sign out first.</p>
            <SignOut className={SECONDARY_LINK} />
          </div>
        ) : <FollowButton target={{ kind: "member_profile", id: person.memberId }} state={relation?.iFollow ?? null} accountId={accountId} onChanged={() => setAgain((value) => value + 1)} />}
        {detail === "full" ? <PersonPanels memberId={person.memberId} isMe={isMe} accountId={accountId} />
          : (
            <>
              <p className="text-ink-soft">{relation?.iFollow === "requested" ? "You asked to follow them. Once they say yes, you see more here." : "Only their followers see more here."}</p>
              {/* A first message may go to anyone whose name the reader sees. It waits there as a request. */}
              <PanelBoundary name="Messages" subject={`${person.memberId}:${accountId}`}><Messages memberId={person.memberId} isMe={false} accountId={accountId} /></PanelBoundary>
            </>
          )}
        {isMe ? null : (
          <div className="flex flex-wrap gap-sm empty:hidden">
            <ReportButton item={{ kind: "member_profile", id: person.memberId }} accountId={accountId} />
            <BlockButton memberId={person.memberId} accountId={accountId} onBlocked={() => { setBlocked(true); setAgain((value) => value + 1); }} />
          </div>
        )}
      </div>
    </>
  );
}

/** Right after a block. The button that had the focus is gone with the page. */
function Blocked() {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  return (
    <>
      <Head name="Profile" />
      <section className={CARD}>
        <h2 ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">You blocked this person</h2>
        <p className="mt-xs text-control text-ink-soft">You don&apos;t see each other here any more. You can take it back on your Safety page.</p>
        <Link href={SAFETY} onClick={guarded(SAFETY)} className={`mt-md ${SECONDARY_LINK}`}>Open Safety</Link>
      </section>
    </>
  );
}

const SignOut = ({ className }: { className: string }) => <Link href={ACCOUNT} onClick={guarded(ACCOUNT)} className={className}>Sign out from Your account</Link>;

/** The same words for every reason, because the server never says which one it is. */
function NotFound({ id, reader }: { id: string | null; reader: Reader }) {
  const joined = reader.kind === "signed-in" && reader.me.state === "joined";
  return (
    <>
      <Head name="Profile" />
      <section className={CARD}>
        <h2 className="font-serif text-subheading">We can&apos;t find that person</h2>
        <p role="status" className="mt-xs text-control text-ink-soft">The link may be wrong, or they don&apos;t show their profile to you.{joined ? "" : " Many people show it only to members."}{reader.kind === "turned-off" ? " Your account is turned off. To use another one, sign out first." : ""}</p>
        {reader.kind === "turned-off" ? <SignOut className={`mt-md ${PRIMARY_LINK}`} /> : reader.kind === "visitor" ? <a href={signInTo(id === null ? PEOPLE : `${PEOPLE}?id=${id}`)} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
          : joined ? <Link href={PEOPLE} onClick={guarded(PEOPLE)} className={`mt-md ${SECONDARY_LINK}`}>Find people</Link>
            : <Link href={JOIN} onClick={guarded(JOIN)} className={`mt-md ${PRIMARY_LINK}`}>Join Terroir</Link>}
      </section>
    </>
  );
}
