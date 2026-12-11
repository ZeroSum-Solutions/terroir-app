"use client";

import { useEffect, useRef } from "react";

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
        Sign in on the pilot page, then come back to this screen.
      </p>
      <a className={`${SECONDARY} mt-lg inline-flex items-center`} href="/pilot">
        Go to the pilot page
      </a>
    </section>
  );
}

export function DeniedPanel({ shouldFocus }: { shouldFocus: boolean }) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>(shouldFocus);
  return (
    <section className={PANEL}>
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>Pilot access isn’t assigned</h2>
      <p className="mt-xs text-body text-grey">
        This account does not have approved catalog access for a venue.
      </p>
    </section>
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
      <h2 className="focus-ring font-serif text-heading-sm" ref={headingRef} tabIndex={-1}>The pilot is temporarily unavailable</h2>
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
      <p className="mt-xs text-body text-grey">This account receives into more than one venue.</p>
      <ul aria-label="Available venues" className="mt-lg space-y-sm">
        {contexts.map((option) => {
          const key = `${option.businessId}:${option.venueId}`;
          const selecting = selectingKey === key;
          return (
            <li key={key}>
              <button
                aria-busy={selecting}
                aria-pressed={selecting}
                className="min-h-11 w-full rounded-card border border-rule-strong bg-surface px-md py-sm text-left text-control font-medium text-ink hover:bg-wash focus-ring disabled:opacity-60"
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
