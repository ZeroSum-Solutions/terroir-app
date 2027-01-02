"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";

import { useSignedInAccount } from "../account/use-signed-in-account";
import { RISK_NOTICE } from "../people/form-parts";
import { signInTo } from "../people/people-api";
import { focusIsFree } from "../safety/free-focus";
import { AroundSheets } from "../safety/safety-sheet";
import { HeldScreen } from "../setup/held-screen";
import type { Refused } from "./clubs-api";
import { LastPress, useMayGoOn } from "./last-press";

const WHO = "We can’t show which account is signed in right now.";
/** For a form without photos. */
export const WORDS_KEPT = "Sign in again, and the words you typed are here.";

/**
 * Shows its content for whoever reads the page: the account that the server names, or null for a visitor. `check` grows each
 * time the server has answered, so that what stands below is read again too. While that is asked again, or has no answer, a
 * visitor's page stays as it is, because nothing on it is anybody's. A signed-in person's page is out of sight, and keeps what
 * was typed and what was sent. `isForm`: something can be typed on it. `after`: what to do once they were signed out, and what is
 * still there then.
 */
export function ClubsReader({ isForm = false, after = isForm ? `${WORDS_KEPT} Photos may have to be added again.` : "Sign in again to go on.", children }: { isForm?: boolean; after?: string; children: (accountId: string | null, check: number) => ReactNode }) {
  const { state, session, reload } = useSignedInAccount();
  const [seen, setSeen] = useState<{ state: typeof state; count: number; session: number; who?: string | null; hasEnded: boolean }>({ state, count: 0, session, hasEnded: false });
  if (seen.state !== state && (state.kind === "ready" || state.kind === "signed-out")) {
    const who = state.kind === "ready" ? state.account.accountId : null, wasIn = seen.session === session && (seen.hasEnded || typeof seen.who === "string");
    setSeen({ state, count: seen.count + 1, session, who, hasEnded: who === null && wasIn });
  }
  // Whom the server named last, as long as nobody has signed in or out since.
  const who = seen.session === session ? seen.who : undefined, isLost = state.kind === "unavailable", isKnown = who !== undefined;
  // The first answer brings the page, and with it a title for somebody who asked for it again and lost the button.
  const again = useRef(false);
  useEffect(() => {
    if (!isKnown || !again.current) return;
    again.current = false;
    if (focusIsFree(null)) document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  }, [isKnown]);

  const held = typeof who !== "string" || state.kind === "ready" ? null : { message: isLost ? WHO + (isForm ? " Anything you typed is still here." : "") : null };
  if (typeof who === "string") {
    return (
      // An open sheet leaves the press on "Try again" free, and goes on as it was once the same person is confirmed.
      <AroundSheets value={held === null ? "shown" : held.message === null ? "asking" : "stuck"}>
        <HeldScreen held={held} onRetry={reload}><LastPress>{children(who, seen.count)}</LastPress></HeldScreen>
      </AroundSheets>
    );
  }
  const problem = isLost ? <ClubsProblem problem={{ code: "unknown", words: WHO }} onRetry={() => { again.current = !isKnown; reload(); }} />
    : seen.hasEnded && who === null ? <ClubsProblem problem={{ code: "SETUP_AUTH_REQUIRED", words: `You were signed out. ${after}` }} /> : null;
  if (who === undefined) return problem ?? <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return <>{problem ? <div className="mb-lg">{problem}</div> : null}<LastPress>{children(null, seen.count)}</LastPress></>;
}

type Way = { href: string; words: string };
const WAYS: Partial<Record<Refused["code"], Way>> = {
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", words: "Join Terroir" },
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  PEOPLE_CONSENT_NEEDED: { href: "/pilot/people/me", words: "Open your profile" },
  [AGE_NEEDED]: { href: "/pilot/age", words: "Confirm your age" },
};
/** The person has to do something about their account first, on another page. */
export const needsAccount = ({ code }: Pick<Refused, "code">) => WAYS[code] !== undefined;

/** Why something wasn't shown or saved, with the way on where there is one. */
export function ClubsProblem({ problem: { code, words }, onRetry, of, pressed = onRetry === undefined }: {
  problem: Pick<Refused, "code" | "words">; /** For a read. */ onRetry?: () => void; /** Which part of the page it is, where several can fail at once. */ of?: string;
  /** It answers a press, so it takes the focus that the pressed button lost, but never from somebody who types. */ pressed?: boolean;
}) {
  const line = useRef<HTMLParagraphElement>(null), mayGoOn = useMayGoOn();
  useEffect(() => {
    if (pressed && !document.activeElement?.matches("input, textarea") && mayGoOn(line.current, line.current?.closest("section, form"))) line.current?.focus();
  }, [pressed, words, mayGoOn]);
  /** The button goes while the page is read again, so the reader goes on at the title above it. */
  const retry = (event: MouseEvent) => {
    if (!pressed) event.currentTarget.closest("section, main")?.querySelector<HTMLElement>("h1, h2")?.focus({ preventScroll: true });
    onRetry?.();
  };
  if (code === "not_ready") return <p className="text-control text-ink-soft">{words}</p>;
  const way = WAYS[code];
  return (
    <div className="grid justify-items-start gap-sm">
      {/* Room below it, so that the button that it speaks of comes out from behind the tab bar too. */}
      <p ref={line} role="alert" tabIndex={-1} className={`${RISK_NOTICE} scroll-mb-20 focus-ring`}>{words}</p>
      {code === "SETUP_AUTH_REQUIRED" ? <a href={signInTo(window.location.pathname + window.location.search)} className={SECONDARY_LINK}>Sign in</a> : null}
      {way ? <Link href={way.href} onClick={guarded(way.href)} className={SECONDARY_LINK}>{way.words}</Link> : null}
      {onRetry && (code === "unknown" || code === ACCOUNT_CHANGED) ? <PressButton aria-label={of && `Try again: ${of}`} onClick={retry}>Try again</PressButton> : null}
    </div>
  );
}
