"use client";

import { useEffect, useRef, useState } from "react";

import type { MyMembership } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { announcePilotSessionChange, isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { recheckEveryTab } from "@/lib/pilot/page-account";
import { useAnswerGuard, type Refused } from "../../setup/setup-api";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import { MAYBE_DELETED, sendPeople } from "../people-api";
import { maybeDone } from "../use-command";
import type { Me } from "../use-me";

const CLOSED = "Your profile is closed. Your account and your bottles are still here.";
/** Joining made the account, but a restaurant uses it now. There was no profile to close. */
const STAYS = "This account stays, because a restaurant uses it. It has no profile.";
const HALF_DONE = "Your profile is closed, but we couldn't confirm that the account is deleted.";
const EARLIER = "We still don't know if the try before this one worked.";
/** For a page without its sign-in. They name nobody, because anyone may read them now. */
const LEFT = { tone: "risk", takesFocus: true, fresh: true, text: "The sign-in ended before we knew if the account was deleted. A deleted account can't sign in, so try that to find out." } as const;
const LEFT_PROFILE = { ...LEFT, text: "The sign-in ended before we knew if the profile was closed. Sign in again to find out." } as const;

/**
 * The last try that didn't end it, and the profile that it was for, or null. While it is `unknown` what became of it, `key` makes
 * the same try of the next one. `earlier`: the one before it was unknown too.
 */
type Try = { accountId: string; memberId: string | null; marked: boolean; key: string; unknown: boolean; earlier: boolean; sent: Refused };
const NO_ANSWER: Refused = { ok: false, status: 0, code: "NO_ANSWER", message: MAYBE_DELETED };
/** A refusal says nothing about the try before it. */
const wordsOf = ({ sent, earlier }: Try) => earlier && sent.code !== "NO_ANSWER" ? `${sent.message} ${EARLIER}` : sent.message;
const halfDone = ({ sent }: Try) => maybeDone(sent) ? `${HALF_DONE} Send it again.` : `${sent.message} ${HALF_DONE}`;
const profileOf = (me: MyMembership) => me.state === "joined" ? me.profile.memberId : null;

/**
 * Deleting the account, or closing the profile of one that stays. The password is passed on, and kept nowhere.
 */
export function useLeave({ state, done, refresh }: Me, { onSend, onSomeoneElse }: { onSend: () => void; /** `unknown`: a try before the refused one still has no answer. */ onSomeoneElse: (message: string, unknown: boolean) => void }) {
  const me = state.kind === "signed-in" ? state.me : null;
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<Try | null>(null);
  /** The profile that was closed from here. */
  const [closedId, setClosedId] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const inFlight = useRef(false), answerGuard = useAnswerGuard(), open = last?.unknown === true;

  // A try is over with its profile. Only one without an answer may have closed that, and a read tells it. An account that joining
  // made would be gone too, so for that one it goes on.
  const isMine = me !== null && last !== null && last.accountId === me.accountId, isSame = isMine && last.memberId === profileOf(me);
  const closedSince = open && isMine && !isSame && me.state === "not_joined" ? last.memberId : null;
  const found = closedSince !== null && !me!.marked && !sending;
  if (last !== null && (me === null ? !open : !isSame && (closedSince === null || found))) setLast(null);
  const [news, setNews] = useState<object | null>(null);
  if (found) setNews({});
  // The part that had the focus went with the profile. Someone in the navigation around the page stays there.
  useEffect(() => { if (news) done(CLOSED, { takesFocus: document.activeElement === document.body, everywhere: true }); }, [news, done]);
  useRetryOnReconnect(open && !sending, refresh);
  // Somebody signed in or out. The server may go on with the try, and this page is for whoever is here now.
  useEffect(() => {
    const over = (event: Event) => { if (!isPilotVisibilityCheck(event)) { inFlight.current = false; setSending(false); } };
    window.addEventListener("terroir:session-changed", over);
    return () => window.removeEventListener("terroir:session-changed", over);
  }, []);
  // Without an answer nobody told the other tabs, or the parts around this page, that the sign-in is gone.
  const isLost = open && state.kind === "visitor";
  useEffect(() => { if (isLost) recheckEveryTab(); }, [isLost]);
  // How it ended is told to the person in front of it. Once they saw it and went away, whoever comes next reads only where they
  // stand, and not that somebody deleted an account here.
  const isNews = gone || isLost, [isOld, setOld] = useState(false);
  useEffect(() => {
    if (!isNews) return;
    let seen = document.visibilityState !== "hidden";
    const turned = () => { if (seen) setOld(true); seen = true; };
    const over = (event: Event) => { if (!isPilotVisibilityCheck(event)) setOld(true); };
    document.addEventListener("visibilitychange", turned);
    window.addEventListener("terroir:session-changed", over);
    return () => { document.removeEventListener("visibilitychange", turned); window.removeEventListener("terroir:session-changed", over); };
  }, [isNews, gone]);

  /** Answers what the form does next. `over`: the form is gone, or the page is about someone else now. */
  async function send(currentPassword: string): Promise<"over" | "wrong" | "refused"> {
    if (me === null || inFlight.current) return "over";
    const earlier = open ? last : null;
    const mine: Try = {
      ...(earlier ?? { accountId: me.accountId, memberId: profileOf(me), marked: me.marked, key: crypto.randomUUID() }), unknown: true, earlier: earlier !== null, sent: NO_ANSWER,
    };
    inFlight.current = true;
    onSend();
    setGone(false);
    setOld(false);
    setLast(mine);
    setSending(true);
    const current = answerGuard();
    const sent = await sendPeople({ version: 1, kind: "delete_account", accountId: mine.accountId, operationKey: mine.key, currentPassword });
    // Deleting takes away the sign-in that all tabs share. That may have been someone else's by now.
    if (!current()) { recheckEveryTab(); return "over"; }
    inFlight.current = false;
    setSending(false);
    if (sent.ok) {
      setLast(null);
      if (sent.data.outcome === "account_deleted") {
        // Every part of the page starts over, and what this tab kept goes with that.
        announcePilotSessionChange();
        setGone(true);
        // They may have looked away from the doubt before it. This is new.
        setOld(false);
        return "over";
      }
      setClosedId(mine.memberId);
      done(mine.memberId === null ? STAYS : CLOSED, { takesFocus: true, everywhere: true });
      return "over";
    }
    if (sent.code === ACCOUNT_CHANGED) { setLast(earlier); onSomeoneElse(sent.message, earlier !== null); return "over"; }
    setLast({ ...mine, unknown: earlier !== null || maybeDone(sent), sent });
    refresh();
    return sent.code === "PEOPLE_PASSWORD_WRONG" ? "wrong" : "refused";
  }

  const isHalf = closedSince !== null;
  return {
    /** The account is deleted, and the person who did that is still here. */
    gone: gone && !isOld && me === null, sending, open, send,
    /** What to say where the sign-in ended before that was known. */
    left: !isLost || isOld ? null : last.marked ? LEFT : LEFT_PROFILE,
    /** The profile whose end needs no other words. */
    closedId: closedSince ?? closedId,
    /** The profile is closed, and the account that should go too may still be there. */
    isHalf,
    why: sending || last === null ? null : isHalf ? halfDone(last) : isSame ? wordsOf(last) : null,
    /** Takes the words away, unless nobody knows yet what the last try did. */
    onHush: () => { if (!open) setLast(null); },
  };
}
export type Leave = ReturnType<typeof useLeave>;
