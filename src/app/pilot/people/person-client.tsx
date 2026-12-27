"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { PEOPLE_REFUSALS, type MyMembership, type PersonPage } from "@/domains/pilot/people/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { FollowButton } from "../feed/follow-button";
import { PersonPanel as Messages } from "../inbox/person-panel";
import { BlockButton } from "../safety/block-button";
import { ReportButton } from "../safety/report-button";
import styles from "../service/pilot-flow.module.css";
import { HeldScreen, mayPass } from "../setup/held-screen";
import { CARD, PRIMARY_LINK, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { PanelBoundary } from "../shell/panel-boundary";
import { PersonPanels } from "../shell/person-panels";
import { FailedRead } from "./failed-read";
import { readPerson, signInTo } from "./people-api";
import { focusIsFree, useFocusTrail } from "./use-focus-trail";
import { SaidLine, useMe, whileUnknown } from "./use-me";
import { useWhoAgain } from "./use-who-again";

const PEOPLE = "/pilot/people", ME = "/pilot/people/me", JOIN = "/pilot/people/join", SAFETY = "/pilot/safety", ACCOUNT = "/pilot/account";
/** The server answers an account that is turned off as it answers a visitor. */
type Reader = Extract<ReturnType<typeof useMe>["state"], { kind: "visitor" | "turned-off" | "signed-in" }>;

/** For a page whose reader went. Anyone may read it now, also much later, so it names nobody and is true for whoever that is. */
const isOver = (what: string) => ({ tone: "risk", takesFocus: false, fresh: false, text: `${what} What was sent from this page before that may not have been saved.` }) as const;
const SIGN_IN_OVER = isOver("Nobody is signed in here any more."), READER_CHANGED = isOver("The account on this device changed."), TURNED_OFF = isOver("The account that is signed in here is turned off.");

/** One person's page, for a visitor too. The server decides what the reader gets, and this shows that and no more. A null `id` is a broken link. */
export function PersonClient({ id }: { id: string | null }) {
  const page = useMe(), trail = useFocusTrail(), checked = useRef<Reader | null>(null);
  const { state } = page;
  /** Who was signed in here last, and whether somebody else was before them. */
  const [last, setLast] = useState<{ accountId: string; second: boolean } | null>(null);
  if (state.kind === "signed-in" && state.me.accountId !== last?.accountId) setLast({ accountId: state.me.accountId, second: last !== null });
  const over = last && (state.kind === "visitor" ? SIGN_IN_OVER : state.kind === "turned-off" ? TURNED_OFF : state.kind === "signed-in" && last.second ? READER_CHANGED : null);
  const content = useSheetsAside(page.held === null ? "shown" : page.held.message === null ? "asking" : "stuck");
  // Another person starts afresh. Another reader does too, because the page goes away until it is known who they are, and so
  // does one who joined or left meanwhile.
  const myId = state.kind === "signed-in" && state.me.state === "joined" ? state.me.profile.memberId : null;
  return (
    <div ref={content} tabIndex={-1} className="outline-none" {...trail}>
      {over ? <div className="mb-md"><SaidLine said={over} /></div> : null}
      {state.kind === "visitor" || state.kind === "turned-off" ? <Person key={id} id={id} reader={state} checkedRef={checked} sure />
        : state.kind === "signed-in" ? <HeldScreen held={page.held} onRetry={page.checkAgain}><Person key={`${id} ${myId}`} id={id} reader={state} checkedRef={checked} sure={page.held === null} /></HeldScreen>
          : <><Head name="Profile" />{whileUnknown(page)}</>}
    </div>
  );
}

/**
 * An open sheet takes every press, also one on the button that tries again. So the sheets go while that button is the way on,
 * and come back with the page. They aren't told: one that is still sending would open again at once, and one that has an answer
 * would drop it unread. Put the ref on the element around them.
 */
function useSheetsAside(page: "shown" | "asking" | "stuck"): RefObject<HTMLDivElement | null> {
  const around = useRef<HTMLDivElement>(null), aside = useRef<HTMLDialogElement[]>([]);
  useEffect(() => {
    const part = around.current!;
    if (page === "shown") {
      const back = aside.current.filter((sheet) => sheet.isConnected);
      aside.current = [];
      // The browser gives the focus back to this when the sheet closes. The button that opened it is forgotten.
      if (back.length > 0 && focusIsFree()) part.focus({ preventScroll: true });
      for (const sheet of back) sheet.showModal();
    }
    if (page !== "stuck") return;
    const open = [...part.querySelectorAll<HTMLDialogElement>("dialog[open]")];
    aside.current = [...aside.current, ...open];
    for (const sheet of open) {
      // The browser tells it with the next picture it draws. In a hidden tab that is when the person comes back.
      sheet.addEventListener("close", (event) => event.stopImmediatePropagation(), { capture: true, once: true });
      sheet.close();
    }
  }, [page]);
  return around;
}

function Head({ name, children }: { name: string; children?: ReactNode }) {
  return <header className={styles.pageHead}><h1 className="font-serif wrap-anywhere"><bdi>{name}</bdi></h1>{children}</header>;
}

/** For an answer that somebody gets who is not signed in. */
const SIGNED_OUT: Refused = { ok: false, status: 401, code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message };

/**
 * `reader` is new after each check of who is here, and the page is read again with it. Nothing is read while that is not
 * `sure`: it would be read for whoever is here then. `checkedRef` has the last one that a page was read for, whoever's page it was.
 */
function Person({ id, reader, checkedRef, sure }: { id: string | null; reader: Reader; checkedRef: RefObject<Reader | null>; sure: boolean }) {
  const [shown, setShown] = useState<PersonPage | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [again, setAgain] = useState(0);
  const router = useRouter(), askWho = useWhoAgain(), trail = useFocusTrail(), part = useRef<HTMLDivElement>(null);
  /** What the newest answer lets the reader see. Null after a refusal, and before there is an answer. A failed read changes nothing. */
  const newest = useRef<PersonPage | "gone" | null>(null);
  const readAgain = () => setAgain((value) => value + 1);
  useRetryOnReconnect(refused !== null && mayPass(refused), readAgain);

  useEffect(() => {
    if (!sure) return;
    const justChecked = checkedRef.current !== reader;
    checkedRef.current = reader;
    if (id === null) return;
    const controller = new AbortController();
    void readPerson(id, controller.signal).then((sent) => {
      if (controller.signal.aborted) return;
      // Once a sign-in has ended, the server answers as it does a visitor, and doesn't say so. A member would hear who
      // follows whom. "Not found" sounds the same to both, so it counts only right after a check of who is here.
      const asVisitor = reader.kind === "signed-in" && reader.me.state === "joined"
        && (sent.ok ? !sent.data.isMe && sent.data.relation === null : sent.code === "PEOPLE_NOT_FOUND" && !justChecked && !blocked);
      const doubtful = asVisitor || (!sent.ok && sent.status === 401 && reader.kind === "signed-in");
      if (!sent.ok && sent.code === "PEOPLE_NOT_FOUND") newest.current = "gone";
      if (askWho(doubtful ? SIGNED_OUT : null)) return;
      if (sent.ok) newest.current = sent.data;
      else if (sent.code !== "PEOPLE_NOT_FOUND" && !mayPass(sent)) {
        // A refusal ends the page at once. Before the age answer the age page opens, and it comes back here.
        newest.current = null;
        setShown(null); setRefused(askForAge(sent.code, router) ? null : sent);
        return;
      }
      // An open sheet has what the reader typed, or tells what they did here, for instance that they blocked this person. When
      // the newest answer would take the sheet away, the page stays as it is until the sheet is closed.
      const sheet = part.current?.querySelector<HTMLDialogElement>("dialog[open]");
      sheet?.addEventListener("close", () => {
        // One that is still sending opens again by itself.
        if (sheet.open) return;
        if (newest.current !== "gone") { setShown(newest.current); return; }
        // Each answer under this sheet added one of these, and one new read is enough.
        newest.current = null;
        setShown(null); readAgain();
      });
      const now = newest.current;
      if (now === "gone" && sheet) return;
      // The other lanes' parts are others when the detail is. A failed read keeps what is on screen, and with it anything typed there.
      setShown((before) => now === "gone" ? null : sheet && before && before.detail !== now?.detail ? before : now);
      setRefused(sent.ok ? null : sent);
      if (sent.ok) setBlocked(false);
    });
    return () => controller.abort();
  }, [id, reader, checkedRef, sure, blocked, again, router, askWho]);

  const failed = refused ? <FailedRead refused={refused} page={`${PEOPLE}?id=${id}`} onRetry={readAgain} /> : null;
  return (
    <div ref={part} tabIndex={-1} className="outline-none" {...trail}>
      {blocked ? <Blocked />
        : id === null || refused?.code === "PEOPLE_NOT_FOUND" ? <NotFound id={id} reader={reader} />
          : shown ? <Shown page={shown} reader={reader} failed={failed} onChanged={readAgain} onBlocked={() => setBlocked(true)} />
            : <><Head name="Profile" />{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>}
    </div>
  );
}

/** What the server let this reader see, with the other lanes' parts. `failed` is why the last look at it did not work. */
function Shown({ page, reader, failed, onChanged, onBlocked }: { page: PersonPage; reader: Reader; failed: ReactNode; onChanged: () => void; onBlocked: () => void }) {
  const me: MyMembership | null = reader.kind === "signed-in" ? reader.me : null;
  const { person, isMe, relation, detail } = page, accountId = me?.accountId ?? null;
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
            <p>This is your own page. {me?.state === "joined" && me.consent === "withdrawn" ? "You took back your agreement to the member terms, so nobody else sees it until you agree again." : "You choose who can see it on Your profile."}</p>
            <Link href={ME} onClick={guarded(ME)} className={SECONDARY_LINK}>Your profile</Link>
          </div>
        ) : me?.state === "not_joined" ? (
          <div className="grid justify-items-start gap-xs">
            <p>Join Terroir to follow people, and to report or block someone.</p>
            <Link href={JOIN} onClick={guarded(JOIN)} className={SECONDARY_LINK}>Join Terroir</Link>
          </div>
        ) : reader.kind === "turned-off" ? (
          <div className="grid justify-items-start gap-xs">
            <p>Your account is turned off, so you see what everyone sees. To use another account, sign out first.</p>
            <SignOut className={SECONDARY_LINK} />
          </div>
        ) : <FollowButton target={{ kind: "member_profile", id: person.memberId }} state={relation?.iFollow ?? null} accountId={accountId} onChanged={onChanged} />}
        {detail === "full" ? <PersonPanels memberId={person.memberId} isMe={isMe} accountId={accountId} />
          : (
            <>
              <p className="text-ink-soft">{relation?.iFollow === "requested" ? "You asked to follow them. Once they say yes, you see more here." : "Only their followers see more here."}</p>
              {/* A first message may go to anyone whose name the reader sees. It waits there as a request. */}
              <PanelBoundary name="Messages" subject={`${person.memberId}:${accountId}`}><Messages memberId={person.memberId} isMe={false} accountId={accountId} /></PanelBoundary>
            </>
          )}
        {isMe || me?.state === "not_joined" ? null : (
          <div className="flex flex-wrap gap-sm empty:hidden">
            <ReportButton item={{ kind: "member_profile", id: person.memberId }} accountId={accountId} />
            <BlockButton memberId={person.memberId} accountId={accountId} onBlocked={onBlocked} />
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
