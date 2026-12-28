"use client";

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { recheckAccount } from "@/lib/pilot/page-account";

import { useSignedInAccount } from "../account/use-signed-in-account";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";

const UNSURE = "We can’t show which account is signed in right now.";

/** Shows its content for the account that the server names, and hides it while that is asked again. `check` grows with every answer, so the content is read again too. A dialog has to close while it `isHeld`: it would still take the keys. */
export function SignedInOnly({ title, back, onClear, children }: { /** The heading until the content brings its own. */ title: string; /** This page, for after signing in. */ back: string; /** Drops what was typed. Left out while there is nothing to type in. */ onClear?: () => void; children: (accountId: string, check: number, isHeld: boolean) => ReactNode }) {
  const { state, session } = useSignedInAccount();
  /** The last answer that named somebody. It stands until a real session change or a signed-out answer. */
  const [last, setLast] = useState<{ state: typeof state; accountId: string | null; session: number; count: number }>({ state, accountId: null, session, count: 0 });
  if (last.state !== state) {
    if (state.kind === "ready") setLast({ state, accountId: state.account.accountId, session, count: last.count + 1 });
    else if (state.kind === "signed-out") setLast({ ...last, state, accountId: null });
  }
  const known = last.session === session ? last.accountId : null;
  const content = useRef<HTMLDivElement>(null), signIn = useRef<HTMLAnchorElement>(null), again = useRef<HTMLButtonElement>(null), retried = useRef(false);
  // The button that asked again is gone while the answer is awaited. After another failure there is a new one, and a visitor goes on at the link.
  useEffect(() => {
    if (!retried.current || state.kind === "loading") return;
    retried.current = false;
    if (document.activeElement === document.body) (state.kind === "signed-out" ? signIn.current : known === null ? again.current : content.current?.querySelector("h1"))?.focus({ preventScroll: true });
  }, [known, state]);
  const askAgain = () => { retried.current = true; recheckAccount(); };
  const titled = (content: ReactNode) => <><h1 className="mb-md font-serif">{title}</h1>{content}</>;

  if (state.kind === "signed-out") {
    return titled(
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">Only you can see your bottles. Sign in to see them.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a ref={signIn} href={`/login?next=${encodeURIComponent(back)}`} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>,
    );
  }
  if (known === null && state.kind === "unavailable") return titled(<Failed retry={again} words={UNSURE} onRetry={askAgain} />);
  if (known === null) return titled(<p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>);
  return (
    <HeldScreen held={state.kind === "ready" ? null : { message: state.kind === "unavailable" ? UNSURE : null }} onRetry={askAgain} onClear={onClear}>
      <div ref={content}>{children(known, last.count, state.kind !== "ready")}</div>
    </HeldScreen>
  );
}

export function Failed({ words, onRetry, retry }: { words: string; onRetry: () => void; retry?: Ref<HTMLButtonElement> }) {
  return (
    <div className="grid justify-items-start gap-sm rounded-card bg-risk-wash p-md">
      <p role="alert" className="text-control text-risk-ink">{words}</p>
      <PressButton ref={retry} onClick={onRetry}>Try again</PressButton>
    </div>
  );
}
