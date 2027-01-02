"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { CARD, PRIMARY_LINK, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { RISK_NOTICE, TextField } from "../form-parts";
import { SignedInAs, useWhose } from "../signed-in-as";
import type { Leave } from "./use-leave";

type Words = { title: string; what: string; stays: string; first: string; opener: string; last: string; keep: string; busy: string };
const SHOWN = "Messages you sent and your notes from club tastings stay with the people who could read them, under the name “Former member”.";
/** Each profile has its own agreement, so this says nothing of an earlier one. */
const HIDDEN = "Messages and tasting notes from this profile stay hidden from the people who could read them.";
const KEPT = "Wine and producer pages you added stay, and so do posts you wrote for a producer's page, what you wrote about a club and its tastings, and the amounts you offered sellers, without your name. Moderators keep a copy of anything that was reported, such as a post or your name. Your handle stays, so that nobody else gets it.";
/** Every lane deletes or ends its own part in the step that closes the profile. */
const ENDS = "You leave your chats, clubs and producer teams. A club without another organiser closes, and a team without another manager ends.";
const HOW_LONG = "We haven't decided yet how long we keep these.";
const DELETE = { last: "Delete my account for good", keep: "Keep my account", busy: "Deleting…" };
/** An account that joining made is deleted. One that was here before stays, and only the profile closes. */
const WORDS: Record<"account" | "unfinished" | "profile", Words> = {
  account: {
    ...DELETE, title: "Delete your account", opener: "Delete my account",
    first: "First download your data, save any photos you want to keep, take your address off tastings you planned, and delete messages and tasting notes that you don't want to stay. You can't do any of this afterwards.",
    what: `You can't sign in again, and you can't undo this. Your name goes from your profile, and your follows end. Your posts, comments, reviews, prices, listings, photos, watched wines and lesson progress are deleted. ${ENDS}`,
    stays: `${KEPT} Your bottles, age answers and agreements stay, and no other member can read them. Our sign-in log keeps your email address. ${HOW_LONG}`,
  },
  // It never had a profile, or the profile is closed and the account is still there. This page can't tell which.
  unfinished: {
    ...DELETE, title: "Delete this account", opener: "Delete this account",
    first: "Download your data first. If this account had a profile, join again to copy or delete your notes from club tastings. You can't do any of this afterwards.",
    what: "You can't sign in with it again, and its photos are deleted. You can't undo this.",
    stays: `If it had a profile, messages and tasting notes from it stay, and you can't delete them afterwards. Posts for a producer's page, words about clubs and amounts offered to sellers stay without a name. Its handle, age answers, agreements and bottles stay too, and no other member can read them. Our sign-in log keeps your email address. ${HOW_LONG}`,
  },
  profile: {
    title: "Close your profile", opener: "Close my profile", last: "Close my profile for good", keep: "Keep my profile", busy: "Closing…",
    first: "First download your data, because your name, your lists and most of what you wrote go. Save any photos you want to keep, take your address off tastings you planned, and delete messages and tasting notes that you don't want to stay. You can't open your messages here afterwards, and your notes only if you join again.",
    what: `You can't undo this. Your name goes, and your follows end. Your posts, comments, reviews, prices, listings, watched wines and lesson progress are deleted, and so are photos you used only there. ${ENDS} Your sign-in, your bottles and any restaurant you work in stay as they are. You can join again, but with another handle.`,
    stays: `${KEPT} Your age answers and agreements stay, and no other member can read them. ${HOW_LONG}`,
  },
};

/** The way out, after a second press and the password. Null for an account that has nothing here to close. */
export function DeleteAccount({ me, cleared, leave, copying }: { me: MyMembership; cleared: number; leave: Leave; /** A copy of their data is on its way. */ copying: boolean }) {
  const joined = me.state === "joined";
  if (!joined && !me.marked) return null;
  return <Leaving key={me.accountId} words={WORDS[!me.marked ? "profile" : joined ? "account" : "unfinished"]} shared={!joined ? null : me.consent === "withdrawn" ? HIDDEN : SHOWN} accountId={me.accountId} cleared={cleared} leave={leave} copying={copying} />;
}

function Leaving({ words, shared, accountId, cleared, leave, copying }: { words: Words; shared: string | null; accountId: string; cleared: number; leave: Leave; copying: boolean }) {
  const id = useId();
  const [asking, setAsking] = useState(false);
  const card = useRef<HTMLElement>(null), opener = useRef<HTMLButtonElement>(null), wasAsking = useRef(false);
  const guard = useLeaveGuardWithWords(leave.sending, "Your answer is still on its way. Wait a moment, then leave.");
  const fold = () => { setAsking(false); leave.onHush(); };
  useOnClear(cleared, fold);
  useEffect(() => {
    if (!asking && wasAsking.current) opener.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  // The form went with the profile, and the words are what comes next.
  const { isHalf } = leave;
  useEffect(() => { if (isHalf && document.activeElement === document.body) card.current?.focus(); }, [isHalf]);
  const why = leave.why ? <p role="alert" className={RISK_NOTICE}>{leave.why}</p> : null;
  return (
    <section ref={card} aria-labelledby={id} tabIndex={-1} className={`${CARD} grid gap-sm text-control outline-none`}>
      <h2 id={id} className="font-serif text-subheading">{words.title}</h2>
      <p>{words.what}</p>
      <h3 className="mt-xs font-medium">What stays</h3>
      <p>{shared} {words.stays}</p>
      <h3 className="mt-xs font-medium">Before you go</h3>
      <p>{words.first}</p>
      {shared === SHOWN ? <p>To hide all messages and tasting notes from this profile, take back your agreement first.</p> : null}
      {guard}
      {asking ? <Password words={words} accountId={accountId} leave={leave} why={why} copying={copying} onKeep={fold} /> : (
        <>
          {why}
          <PressButton ref={opener} disabled={leave.sending} className="justify-self-start" onClick={() => setAsking(true)}>{words.opener}</PressButton>
        </>
      )}
    </section>
  );
}

/** The password stays in its own input until it is known what became of it, so that nobody types it again for a weak connection. */
function Password({ words, accountId, leave: { sending, open, send }, why, copying, onKeep }: { words: Words; accountId: string; leave: Leave; why: ReactNode; copying: boolean; onKeep: () => void }) {
  const id = useId(), whose = useWhose(accountId);
  const form = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const field = () => form.current!.elements.namedItem("currentPassword") as HTMLInputElement;
  useEffect(() => {
    form.current?.focus();
    // The browser may keep this page and show it to whoever comes next.
    const empty = () => form.current?.reset();
    window.addEventListener("pagehide", empty);
    return () => window.removeEventListener("pagehide", empty);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (copying) return;
    const typed = field().value;
    flushSync(() => setProblem(typed ? null : "Type your current password."));
    if (!typed) { field().focus(); return; }
    const next = await send(typed);
    if (next === "over" || !form.current) return;
    if (next === "wrong") field().value = "";
    // The button loses the focus while it is busy. Someone who went on to another part of the page keeps it there.
    const here = document.activeElement;
    if (here === document.body || form.current.contains(here)) (next === "wrong" ? field() : form.current).focus();
  }

  const none = whose.known?.email === null;
  return (
    <form ref={form} tabIndex={-1} method="post" noValidate onSubmit={(event) => void submit(event)} aria-label={words.title} aria-busy={sending || undefined}
      className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md focus-ring">
      {why}
      <SignedInAs {...whose} />
      {none ? <p>We can&apos;t check a password without an email address, so this can&apos;t be done here.</p> : <>
        {/* Tells a password manager whose password it is. */}
        <input type="text" name="username" autoComplete="username" value={whose.known?.email ?? ""} readOnly hidden />
        <TextField id={id} name="currentPassword" type="password" problems={{ currentPassword: problem }} label="Current password" autoComplete="current-password" autoCorrect="off" readOnly={sending} />
        {copying ? <p>Your data is still being copied. Wait for that first.</p> : null}
      </>}
      <div className="flex flex-wrap gap-xs">
        {none ? null : <PressButton type="submit" tone="danger" busy={sending} disabled={copying}>{sending ? words.busy : words.last}</PressButton>}
        {/* Once it was sent, nobody can promise that anything is kept. */}
        <PressButton disabled={sending} onClick={onKeep}>{open ? "Not now" : words.keep}</PressButton>
      </div>
    </form>
  );
}

/** In place of the whole page. It names nobody, because the next person at this device may read it. */
export function Gone() {
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.focus(); }, []);
  return (
    <section ref={card} tabIndex={-1} role="status" className={`${CARD} outline-none`}>
      <h2 className="font-serif text-subheading">Your account is deleted</h2>
      <p className="mt-xs text-control text-ink-soft">Nobody is signed in on this device now. If you downloaded your data here, delete that file too.</p>
      {/* Plain link: /login is a document-only entrance. */}
      <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Go to sign in</a>
    </section>
  );
}
