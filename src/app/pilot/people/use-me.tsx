"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount, recheckAccount, sessionCount } from "@/lib/pilot/page-account";
import { confirmedAt, failedAt, heldBy, mayPass, type Confirmed, type Held } from "../setup/held-screen";
import { CARD, clearSetupStorage, PRIMARY_LINK, useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { OK_NOTICE, RISK_NOTICE } from "./form-parts";
import { NOT_READY, readMe } from "./people-api";

type Load =
  | { kind: "loading" } | { kind: "not-ready"; message: string } | { kind: "unavailable"; message: string }
  /** `session` is the session change it was read in: after another one, nothing of it is shown. */
  | { kind: "visitor"; session: number } | { kind: "turned-off"; session: number }
  | { kind: "signed-in"; me: MyMembership; confirmed: Confirmed; session: number };
/** `about` is the only account that reads the line. Null until the next read finds who is here now. */
type Said = { tone: "ok" | "risk"; text: string; about: string | null; takesFocus: boolean; session: number };

/**
 * Who is here and where they stand: the first question of every People screen. A return to the tab asks it again. A visitor
 * stays on screen meanwhile, because nobody's data is there but what they typed. A signed-in person's page is `held` until
 * the same account is confirmed.
 */
export function useMe() {
  const session = useSessionRevision();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [again, setAgain] = useState(0);
  const [said, setSaid] = useState<Said | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const started = sessionCount();
    void (async () => {
      const sent = await readMe(controller.signal);
      // A session change counts at once, and aborts this read only when the page draws again.
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (sent.ok) {
        const { accountId } = sent.data;
        // Before the page may start over for them, which counts as a session change.
        setSaid((previous) => {
          if (!previous || previous.about === accountId) return previous;
          return previous.about === null && previous.session === session.changes ? { ...previous, about: accountId } : null;
        });
        // Someone else than before starts the page over now, and not when a slower read finds out and they have begun to type.
        if (!confirmAccount(accountId)) return;
        // What another account left in this tab goes before anything of this one is shown.
        clearSetupStorage(accountId);
        setLoad({ kind: "signed-in", me: sent.data, confirmed: confirmedAt(session.checks), session: session.changes });
        return;
      }
      if (sent.status === 401) {
        // Everything said so far was about someone signed in.
        setSaid(null);
        setLoad({ kind: "visitor", session: session.changes });
        return;
      }
      setLoad((previous) => {
        if (sent.code === "SETUP_ACTOR_DISABLED") return { kind: "turned-off", session: session.changes };
        if (sent.code === NOT_READY) return { kind: "not-ready", message: sent.message };
        // No answer keeps what was on screen, so nobody loses what they typed to a weak connection.
        if (!mayPass(sent) || (previous.kind !== "visitor" && previous.kind !== "signed-in") || previous.session !== session.changes) return { kind: "unavailable", message: sent.message };
        return previous.kind === "visitor" || previous.confirmed.checked === session.checks ? previous : { ...previous, confirmed: failedAt(session.checks, sent.message) };
      });
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, again]);

  /** Reads again and leaves the page as it is meanwhile. */
  const refresh = useCallback(() => setAgain((value) => value + 1), []);
  /** Every part of the page asks again, so one that also got no answer does not stay behind. */
  const checkAgain = useCallback(() => {
    setLoad((previous) => previous.kind === "unavailable" ? { kind: "loading" } : previous);
    recheckAccount();
  }, []);
  useRetryOnReconnect(load.kind === "unavailable", checkAgain);

  const state: Load = "session" in load && load.session !== session.changes ? { kind: "loading" } : load;
  const about = state.kind === "signed-in" ? state.me.accountId : null;
  return {
    state, refresh, checkAgain,
    /** Something worked for the person on screen. Pass `takesFocus` when that took away the part they were using. */
    done: (text: string, takesFocus = false) => setSaid({ tone: "ok", text, about, takesFocus, session: session.changes }),
    held: state.kind === "signed-in" ? heldBy(state.confirmed, session.checks) : null as Held | null,
    /** Someone else is here now, or this person signed in elsewhere. The page starts over for them, and tells them why. */
    someoneElse: (message: string) => {
      setSaid({ tone: "risk", text: message, about: null, takesFocus: true, session: session.changes });
      setLoad({ kind: "loading" });
      recheckAccount();
    },
    unsay: () => setSaid(null),
    /** For the account on screen. When it can't be read who that is, a line for whoever is here now is all there is to say. */
    said: said && (said.about === null ? state.kind === "unavailable" && said.session === session.changes : said.about === about) ? said : null,
  };
}
export type Me = ReturnType<typeof useMe>;

/** Put it inside the held part of a page: it is about one person. It takes the focus when what the person was using is gone from the page. That also scrolls it into view. */
export function SaidLine({ said }: { said: Me["said"] }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (said?.takesFocus) line.current?.focus(); }, [said]);
  if (!said) return null;
  return <p ref={line} tabIndex={-1} role={said.tone === "ok" ? "status" : "alert"} className={`${said.tone === "ok" ? OK_NOTICE : RISK_NOTICE} outline-none`}>{said.text}</p>;
}

/** The page while it is not known who is here, or this part is not built. Null once it is known. */
export function whileUnknown({ state, said, checkAgain }: Me): ReactNode {
  if (state.kind === "loading") return <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  if (state.kind === "turned-off") return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">This account is turned off</h2>
      <p role="alert" className="mt-xs text-control text-ink-soft">You can&apos;t join or use a profile with it. To use another account, sign out first.</p>
      <Link href="/pilot/account" onClick={guarded("/pilot/account")} className={`mt-md ${PRIMARY_LINK}`}>Sign out from Your account</Link>
    </section>
  );
  if (state.kind === "not-ready") return <p className="text-control text-ink-soft">{state.message}</p>;
  if (state.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <SaidLine said={said} />
      <p role="alert" className={RISK_NOTICE}>{state.message}</p>
      <PressButton onClick={checkAgain}>Try again</PressButton>
    </div>
  );
  return null;
}
