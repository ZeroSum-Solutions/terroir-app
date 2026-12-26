"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { selectedWorkspace, workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../setup/held-screen";
import { CARD, clearSetupStorage, PRIMARY_LINK, sendSetup, useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import type { Cellar } from "./use-storage";

/** The cellars, always with the account they were listed for. */
const listSchema = workspacesSchema.required({ accountId: true });
type Personal = Extract<WorkspaceContext, { kind: "personal" }>;
type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-cellar" } | { kind: "unavailable"; message: string }
  | { kind: "ready"; accountId: string; cellars: Personal[]; confirmed: Confirmed; session: number; /** How often the server has named them. */ count: number };

const Typing = createContext<(drop: (() => void) | null) => void>(() => undefined);
/** A form says that it holds typing. When the account can't be confirmed, the page can then offer to `drop` it, so that links work again. */
export function useTyping(typing: boolean, drop: () => void) {
  const tell = useContext(Typing);
  const latest = useRef(drop);
  useEffect(() => { latest.current = drop; });
  useEffect(() => {
    if (!typing) return;
    tell(() => () => latest.current());
    return () => tell(null);
  }, [typing, tell]);
}

/**
 * Shows its content for one personal cellar of the signed-in person: the one in the address, or the only one there is when it
 * names none. Otherwise the person picks. Each return to the tab hides the page until the same account is confirmed. `title` is
 * for a page whose heading comes with its content.
 */
export function CellarOnly({ title, children }: { title?: string; children: (cellar: Cellar) => ReactNode }) {
  const session = useSessionRevision();
  const params = useSearchParams();
  const pathname = usePathname();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [again, setAgain] = useState(0);
  const [drop, setDrop] = useState<(() => void) | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    const started = sessionCount();
    void sendSetup("/api/pilot/workspaces", listSchema, { signal: stop.signal }).then((sent) => {
      // A session change counts at once, and stops this read only when the page draws again.
      if (stop.signal.aborted || started !== sessionCount()) return;
      if (sent.ok) {
        // Someone else than before starts every screen over.
        if (!confirmAccount(sent.data.accountId)) return;
        clearSetupStorage(sent.data.accountId);
        const cellars = sent.data.contexts.filter((one): one is Personal => one.kind === "personal" && one.capabilities.collection);
        setLoad((last) => ({
          kind: "ready", accountId: sent.data.accountId, cellars, confirmed: confirmedAt(session.checks), session: session.changes,
          count: last.kind === "ready" ? last.count + 1 : 1,
        }));
        return;
      }
      // No answer keeps the page, still hidden, so nobody loses what they typed to a weak connection.
      setLoad((last) => sent.status === 401 ? { kind: "signed-out" }
        // An account that hasn't finished joining has none. That is an answer, and asking again gives the same.
        : sent.status === 403 ? { kind: "no-cellar" }
        : last.kind === "ready" && last.session === session.changes && mayPass(sent) ? { ...last, confirmed: failedAt(session.checks, sent.message) }
          : { kind: "unavailable", message: sent.message });
    });
    return () => stop.abort();
  }, [session.checks, session.changes, again]);

  const retry = useCallback(() => {
    setLoad((last) => last.kind === "ready" ? { ...last, confirmed: { ...last.confirmed, failed: null } } : { kind: "loading" });
    setAgain((value) => value + 1);
  }, []);
  useRetryOnReconnect(load.kind === "unavailable", retry);

  const named = (content: ReactNode) => (title ? <Named title={title}>{content}</Named> : content);
  if (load.kind === "signed-out") {
    return named(
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">Sign in to see where your bottles are.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>,
    );
  }
  if (load.kind === "no-cellar") return named(<NoCellar />);
  if (load.kind === "unavailable") return named(<Failed words={load.message} onRetry={retry} />);
  if (load.kind === "loading" || load.session !== session.changes) return named(<p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>);

  const { accountId, cellars, confirmed, count } = load;
  // As the bar around the page has it: with a restaurant in the address it shows that restaurant, and never somebody's own racks under its name.
  const cellar = selectedWorkspace(cellars, params);
  /** The same page for another cellar. A restaurant in the address would stand in its way. */
  function hrefFor(tenantId: string): string {
    const next = new URLSearchParams(params);
    for (const name of ["businessId", "venueId"]) next.delete(name);
    next.set("tenantId", tenantId);
    return `${pathname}?${next}`;
  }
  const held = heldBy(confirmed, session.checks);
  const heading = title && (held || !cellar);
  return (
    // Always here, so that the content stays the same one, with what is typed in it.
    <div className={heading ? "grid gap-md" : undefined}>
      {heading ? <h1 className="font-serif">{title}</h1> : null}
      <HeldScreen held={held} onRetry={retry} onClear={drop ?? undefined}>
        {cellar ? (
          <Typing value={setDrop}>
            <Fragment key={`${accountId}/${cellar.tenantId}`}>{children({ accountId, tenantId: cellar.tenantId, check: count })}</Fragment>
          </Typing>
        ) : cellars.length === 0 ? <NoCellar /> : (
          <section className={CARD}>
            <h2 className="font-serif text-subheading">Choose a cellar</h2>
            <div className="mt-md flex flex-wrap gap-sm">
              {cellars.map(({ tenantId, tenantName }) => {
                const href = hrefFor(tenantId);
                return <Link key={tenantId} href={href} onClick={guarded(href)} className={`${SECONDARY_LINK} wrap-anywhere`}>{tenantName}</Link>;
              })}
            </div>
          </section>
        )}
      </HeldScreen>
    </div>
  );
}

const NoCellar = () => (
  <section className={CARD}>
    <h2 className="font-serif text-subheading">You don’t have a cellar here</h2>
    <p className="mt-xs text-control text-ink-soft">Storage shows your own bottles, and this account has no personal collection.</p>
  </section>
);

/** A heading, for as long as the page has no other. */
export const Named = ({ title, children }: { title: string; children: ReactNode }) => <div className="grid gap-md"><h1 className="font-serif">{title}</h1>{children}</div>;

/** A button that can't be used for a moment looks so, and keeps the focus. */
export const OFF = "aria-disabled:translate-y-0 aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:[background:var(--t-surface-sunken)] aria-disabled:text-ink-disabled aria-disabled:shadow-none aria-disabled:backdrop-blur-none";

/** What could not be shown, or is not known, and the way to ask again. With `onCancel` it stands in for something the person opened, so it takes the focus and has a way back. */
export function Failed({ words, onRetry, onCancel, verb = "Try again" }: { words: string; onRetry: () => void; onCancel?: () => void; verb?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const reason = useRef<HTMLParagraphElement>(null);
  const opened = onCancel !== undefined;
  useEffect(() => { if (opened) reason.current?.focus(); }, [opened]);
  /** All of this goes while it is asked again, so the part of the page around it takes the focus. */
  function again() {
    box.current?.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
    onRetry();
  }
  return (
    <div ref={box} className={`${CARD} grid justify-items-start gap-md`}>
      <p ref={reason} tabIndex={-1} role="alert" data-why="" className="w-full rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">{words}</p>
      <div className="flex flex-wrap gap-sm">
        <PressButton onClick={again}>{verb}</PressButton>
        {onCancel ? <PressButton onClick={onCancel}>Cancel</PressButton> : null}
      </div>
    </div>
  );
}
