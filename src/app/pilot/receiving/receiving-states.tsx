"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { PANEL, SECONDARY } from "./receiving-styles";
import { UNAVAILABLE_MESSAGE } from "./receiving-api";
import type { PilotScopeView } from "./receiving-api";

/**
 * The four screens that are NOT the receiving form: no session, no grant, no
 * service, and more than one venue to choose between. They mirror
 * `src/app/pilot/pilot-client.tsx` deliberately — an operator who has seen the
 * pilot page has already seen these, and none of them says more about the
 * account than the server did.
 *
 * Each panel focuses its own heading on mount: `ReceivingClient` swaps in a
 * whole new subtree per state, so without this a screen reader user's focus
 * silently falls back to <body> on every transition. `shouldFocus` is false
 * for the state the initial async load resolves to (no user action yet, so
 * stealing focus would violate WCAG 3.2.1) and true for every state reached
 * by a user's search/choice/retry.
 */

function useFocusOnMount<T extends HTMLElement>(shouldFocus: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (shouldFocus) ref.current?.focus();
  }, [shouldFocus]);
  return ref;
}

export function SignedOutPanel({ shouldFocus }: { shouldFocus: boolean }) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>(shouldFocus);
  return (
    <section className={PANEL}>
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>Sign in to receive stock</h2>
      <p className="mt-xs text-body text-grey">
        Sign in, then come back to this screen.
      </p>
      <a className={`${SECONDARY} mt-lg inline-flex items-center`} href="/pilot">
        Sign in
      </a>
    </section>
  );
}

export function DeniedPanel({ shouldFocus }: { shouldFocus: boolean }) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>(shouldFocus);
  return (
    <section className={PANEL}>
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>You can’t receive stock here</h2>
      <p className="mt-xs text-body text-grey">
        This account isn’t allowed to receive stock at this venue, or its access has changed. Ask an owner to check your role.
      </p>
      <a className={`${SECONDARY} mt-lg inline-flex items-center`} href="/pilot/today">Go to Today</a>
    </section>
  );
}

/** Workspace links ask open drafts first, as the navigation does. */
export function GuardedLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link className={`${SECONDARY} inline-flex items-center`} href={href} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }}>{children}</Link>;
}

/**
 * Catalog access without the receive grant: the server would refuse every
 * receipt (0153_stock_ledger.sql grant check), so no receiving form is shown.
 * Someone who may correct receipts still reaches history and corrections.
 */
export function NoReceivePanel({ scope, canCorrect, listKept = false, children }: { scope: PilotScopeView; canCorrect: boolean; listKept?: boolean; children?: ReactNode }) {
  const query = `?businessId=${encodeURIComponent(scope.businessId)}&venueId=${encodeURIComponent(scope.venueId)}`;
  return (
    <div className="space-y-lg">
      <section className={PANEL} data-pilot-receiving-no-receive>
        <h2 className="font-serif text-heading-sm">Receiving isn’t part of your role here</h2>
        <p className="mt-xs break-words text-body text-grey">
          {canCorrect
            ? `You can review and correct past receipts at ${scope.venueName}. Ask an owner if you also need to receive deliveries.`
            : `Someone with receiving access records deliveries at ${scope.venueName}. Ask an owner if you need it.`}
        </p>
        {listKept ? <p className="mt-sm break-words text-body text-grey">The delivery you started is kept in this browser and comes back if your access does.</p> : null}
        <div className="mt-lg flex flex-wrap gap-sm">
          <GuardedLink href={`/pilot/today${query}`}>Go to Today</GuardedLink>
          <GuardedLink href={`/pilot/discovery${query}`}>Look up wine in stock</GuardedLink>
        </div>
      </section>
      {canCorrect ? children : null}
    </div>
  );
}

export function UnavailablePanel({
  onRetry,
  shouldFocus,
}: {
  onRetry: () => void;
  shouldFocus: boolean;
}) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>(shouldFocus);
  return (
    <section className={PANEL}>
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>Receiving isn’t loading</h2>
      <p className="mt-xs text-body text-grey">{UNAVAILABLE_MESSAGE}</p>
      <button className={`${SECONDARY} mt-lg`} onClick={onRetry} type="button">Try again</button>
    </section>
  );
}

export function ContextChoicePanel({
  contexts,
  onSelect,
  selectingKey,
  shouldFocus,
}: {
  contexts: PilotScopeView[];
  onSelect: (context: PilotScopeView) => void;
  selectingKey: string | null;
  shouldFocus: boolean;
}) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>(shouldFocus);
  return (
    <section className={PANEL}>
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>Choose a venue</h2>
      <p className="mt-xs text-body text-grey">You receive stock at more than one venue. Choose where this delivery goes.</p>
      <ul aria-label="Available venues" className="mt-lg space-y-sm">
        {contexts.map((option) => {
          const key = `${option.businessId}:${option.venueId}`;
          const selecting = selectingKey === key;
          return (
            <li key={key}>
              <button
                aria-busy={selecting}
                aria-pressed={selecting}
                className="min-h-11 w-full break-words rounded-card border border-rule-strong bg-surface px-md py-sm text-left text-control font-medium text-ink hover:bg-wash focus-ring disabled:opacity-60"
                data-pilot-context-option
                disabled={selectingKey !== null}
                onClick={() => onSelect(option)}
                type="button"
              >
                {option.venueName}
                <span className="block text-body-sm font-normal text-grey">
                  {option.businessName}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
