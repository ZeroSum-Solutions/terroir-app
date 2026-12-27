"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { HANDLE_MAX, HANDLE_MIN } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";
import { CARD, finishRequestKey, PRIMARY_LINK, requestKeyFor, settleRequestKey, useAnswerGuard, useLeaveGuardWithWords, useOnClear } from "../../setup/setup-api";
import { AgeFields, MemberTerms, RefusedLine, TextField, TickField, type Problems, type Refused } from "../form-parts";
import { sendPeople, signInTo } from "../people-api";
import { checkJoin, JOIN_FIELDS } from "./join-check";

const PAGE = "/pilot/people/join";
/** The refusals that are about the handle. The person can only pick another one. */
const HANDLE_REFUSALS = ["PEOPLE_HANDLE_TAKEN", "PEOPLE_HANDLE_RESERVED"];

/**
 * Joining, in one form. Without an account it also asks for an email and a password, and the server makes the account and
 * signs nobody in. What is typed stays in the fields only, and goes when the page is left: this may be a shared tablet.
 */
export function JoinForm({ account, cleared, onSend, onJoined, onSomeoneElse }: {
  /** The signed-in account on screen, or null for a visitor. */
  account: string | null;
  cleared: number;
  /** The form is being sent, so what the page said before is over. */
  onSend: () => void;
  onJoined: (outcome: "joined" | "already_joined") => void;
  /** The server found another account than this form was for. */
  onSomeoneElse: (message: string) => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [notice, setNotice] = useState<Refused | null>(null);
  const [visible, setVisible] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentAs, setSentAs] = useState<string | null>(null);
  // Set at once, so a second press in the same moment sends nothing.
  const inFlight = useRef(false);
  /** Counts how often the form was emptied, so a later answer can't put anything back on the page. */
  const visit = useRef(0);
  const answerGuard = useAnswerGuard();
  const held = useLeaveGuardWithWords(sending, "Your form is still being sent. Wait for the answer, so you know if it worked.");

  /** The key of a send without an answer holds what was typed, so it goes too. Joining twice does no harm. */
  const forget = useCallback(() => { if (account !== null) finishRequestKey(account, "join"); }, [account]);
  const empty = useCallback(() => {
    form.current?.reset();
    forget();
    setProblems({}); setNotice(null); setVisible(false); setSentAs(null);
  }, [forget]);
  useOnClear(cleared, empty);
  useEffect(() => {
    // Drawn at once, because the browser may freeze the page right after, and show it again to the next person.
    const leave = () => { visit.current += 1; inFlight.current = false; flushSync(() => { empty(); setSending(false); }); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) leave(); };
    // A visitor's form stays on screen while a return to the tab is checked. It may be another person who came back.
    const cover = () => setVisible(false);
    const events = [["pagehide", leave], ["pageshow", restored], ["terroir:session-changed", cover]] as [string, EventListener][];
    for (const [name, listener] of events) window.addEventListener(name, listener);
    return () => { for (const [name, listener] of events) window.removeEventListener(name, listener); forget(); };
  }, [empty, forget]);

  const focus = (field: Element | RadioNodeList | null | undefined) => (field as HTMLElement | null | undefined)?.focus();
  /**
   * Drawn first, so the field already names its problem when it takes the focus. The focus says nothing to someone who is in
   * that field already, so the line by the button does. It goes first, because the same words twice are read out once.
   */
  function refuse(found: Problems, message: string) {
    flushSync(() => setNotice(null));
    flushSync(() => { setProblems(found); setNotice({ code: "", message }); });
    focus(form.current?.elements.namedItem(JOIN_FIELDS.find((name) => found[name]) ?? ""));
  }
  function startAgain() {
    flushSync(empty);
    focus(form.current?.elements.namedItem("email"));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const checked = checkJoin(new FormData(form.current!), account !== null);
    if (!checked.ok) { refuse(checked.problems, "Nothing was sent. Check the fields marked above."); return; }
    const { details, signUp } = checked;
    inFlight.current = true;
    setSending(true); setProblems({}); setNotice(null); setVisible(false); onSend();
    const current = answerGuard(), started = visit.current;
    const sent = signUp
      ? await sendPeople({ version: 1, kind: "create_account", ...signUp, ...details })
      : await sendPeople({ version: 1, kind: "join", accountId: account!, operationKey: requestKeyFor(account!, "join", details), ...details });
    if (!current() || visit.current !== started) return;
    inFlight.current = false;
    flushSync(() => setSending(false));
    if (account !== null) settleRequestKey(account, "join", sent);
    if (sent.ok) {
      if (sent.data.kind === "join") onJoined(sent.data.outcome);
      else { empty(); setSentAs(signUp!.email); }
      return;
    }
    if (sent.code === ACCOUNT_CHANGED || sent.code === "PEOPLE_ALREADY_SIGNED_IN") { empty(); onSomeoneElse(sent.message); }
    else if (HANDLE_REFUSALS.includes(sent.code)) refuse({ handle: sent.message }, "Nothing was saved. Check the handle.");
    else {
      flushSync(() => setNotice(sent));
      // The button loses the focus while it is busy, and trying again is what comes next.
      if (document.activeElement === document.body) focus(form.current?.querySelector("[type=submit]"));
    }
  }

  if (sentAs !== null) return <SignInNext email={sentAs} onStartAgain={startAgain} />;
  const field = { id, problems, readOnly: sending };
  const tick = { id, problems, disabled: sending };
  const secret = { ...field, type: visible && !sending ? "text" : "password", autoComplete: "new-password", autoCorrect: "off" };
  return (
    <form ref={form} onSubmit={(event) => void submit(event)} noValidate method="post" aria-label="Join Terroir" aria-busy={sending || undefined} className="grid gap-lg">
      {account === null ? (
        <section className={`${CARD} grid gap-md`}>
          <h2 className="font-serif text-subheading">Your account</h2>
          <div>
            <p className="text-control text-ink-soft">Already have a Terroir account, also one from a restaurant?</p>
            <a href={signInTo(PAGE)} className="inline-flex min-h-11 items-center text-control text-ink underline focus-ring">Sign in first, then join with it</a>
          </div>
          <TextField {...field} name="email" label="Email address" type="email" inputMode="email" autoComplete="email" />
          <TextField {...secret} name="password" label="Password" hint={`Use at least ${NEW_PASSWORD_MIN} characters.`} />
          <TextField {...secret} name="passwordAgain" label="Password again" />
          <label className="flex min-h-11 items-center gap-sm text-control">
            <input type="checkbox" checked={visible} disabled={sending} onChange={(event) => setVisible(event.target.checked)} className="size-5 focus-ring" />
            Show passwords
          </label>
        </section>
      ) : null}
      <section className={`${CARD} grid gap-md`}>
        <h2 className="font-serif text-subheading">Your profile</h2>
        <p className="text-control text-ink-soft">It starts open to your followers only. Other members who look up your handle still see your name, and can ask to follow you.</p>
        <TextField {...field} name="handle" label="Handle" autoComplete="off" autoCorrect="off"
          hint={`Your short name, such as @cellar_door. ${HANDLE_MIN} to ${HANDLE_MAX} letters, numbers and underscores. Capitals become small letters. You can't change it later.`} />
        <TextField {...field} name="displayName" label="Name" hint="Other people see this. It can be a nickname." autoCapitalize="words" autoComplete="nickname" />
      </section>
      <section className={`${CARD} grid gap-md`}>
        <h2 className="font-serif text-subheading">Your age and the terms</h2>
        <AgeFields {...tick} />
        <MemberTerms />
        <TickField {...tick} name="agreed">I agree to the member terms</TickField>
      </section>
      {held}
      {notice ? <RefusedLine refused={notice} page={PAGE} /> : null}
      <PressButton type="submit" tone="primary" size="lg" className="w-full sm:w-auto sm:justify-self-start" busy={sending}>
        {sending ? (account === null ? "Creating your account…" : "Joining…") : account === null ? "Create my account" : "Join"}
      </PressButton>
    </form>
  );
}

/**
 * After a sign-up. The same words for everyone: they must not tell whether the email had an account, or the handle was
 * taken. The email is shown so a typing slip is noticed, because no message is sent to it.
 */
function SignInNext({ email, onStartAgain }: { email: string; onStartAgain: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <section className={CARD}>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">Now sign in</h2>
      <p className="mt-xs text-control">Use <span className="font-medium wrap-anywhere">{email}</span> and the password you just chose.</p>
      <p className="mt-sm text-control text-ink-soft">If someone else has your handle, you pick another one after you sign in. If this email already had an account, that account and its password stay as they were.</p>
      <p className="mt-sm text-control text-ink-soft">Is the email wrong? Start again with the right one, and with another handle: this one may stay with the wrong email.</p>
      <div className="mt-md flex flex-wrap gap-sm">
        <a href={signInTo(PAGE)} className={PRIMARY_LINK}>Sign in</a>
        <PressButton onClick={onStartAgain}>Use another email</PressButton>
      </div>
    </section>
  );
}
