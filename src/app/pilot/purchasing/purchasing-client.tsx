"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { DEFAULT_WINDOW_DAYS, type WindowDays } from "@/domains/analytics/market/history";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { loadPurchasing, purchasingHref, type PurchasingLoad, type VenueSelection } from "./purchasing-api";
import { PurchasingList, type ListView } from "./purchasing-list";
import { timeWords } from "./purchasing-words";

const CARD = "rounded-card border border-rule bg-surface p-lg shadow-card";
const PERIODS: readonly WindowDays[] = [7, 28, 90];
const EMPTY_VIEW: ListView = { query: "", open: null };
/** A read that never answers must not leave the screen saying "working" for ever. */
export const READ_LIMIT_MS = 45_000;

function PeriodChoice({ days, onChange }: { days: WindowDays; onChange: (days: WindowDays) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-pill border border-rule bg-surface-sunken/85 p-1">
      {PERIODS.map((option) => (
        <button key={option} type="button" aria-pressed={days === option} onClick={() => onChange(option)}
          className={`min-h-11 rounded-pill px-3.5 text-body-sm font-medium tracking-tight transition-colors duration-150 focus-ring-inset ${days === option
            ? "[background:var(--t-merlot-gradient)] text-white [box-shadow:var(--t-shadow-merlot)]" : "text-ink-soft hover:bg-surface/80 hover:text-ink"}`}>
          {option} days
        </button>
      ))}
    </div>
  );
}

function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center justify-between gap-sm ${CARD}`}>
      <p className="min-w-0 text-control text-ink">{message}</p>
      {onRetry ? <PressButton size="sm" onClick={onRetry}>Try again</PressButton> : null}
    </div>
  );
}

function VenueChoices({ contexts }: { contexts: Extract<PurchasingLoad, { kind: "choices" }>["contexts"] }) {
  return (
    <nav aria-label="Choose a venue" className={`space-y-md ${CARD}`}>
      <p className="text-control font-medium text-ink">Choose a venue.</p>
      <ul className="flex flex-col gap-sm">
        {contexts.map((context) => {
          const href = purchasingHref(context);
          return <li key={`${context.businessId}:${context.venueId}`}>
            <Link href={href} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }}
              className="flex min-h-11 items-center break-words rounded-lg border border-rule bg-surface-raised px-md py-sm text-body-sm font-medium text-ink transition-colors hover:border-mark/50 hover:bg-surface focus-ring">
              {context.businessName}: {context.venueName}
            </Link>
          </li>;
        })}
      </ul>
    </nav>
  );
}

/** What one venue is running low on. Read only: every figure comes from the purchasing read. */
export function PurchasingClient({ initialScope }: { initialScope?: VenueSelection }) {
  const businessId = initialScope?.businessId, venueId = initialScope?.venueId;
  const [days, setDays] = useState<WindowDays>(DEFAULT_WINDOW_DAYS);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState(0);
  // A new object for each question, so an answer to an earlier one, even for the same venue, is never shown.
  const asked = useMemo(() => ({ businessId, venueId, days, attempt, session }), [businessId, venueId, days, attempt, session]);
  const [answer, setAnswer] = useState<{ asked: typeof asked; load: PurchasingLoad } | null>(null);
  const [kept, setKept] = useState<{ owner: string; view: ListView } | null>(null);

  useEffect(() => {
    // Someone else may be signed in now: what is on screen goes until the server answers again.
    const recheck = () => setSession((value) => value + 1);
    window.addEventListener("terroir:session-changed", recheck);
    return () => window.removeEventListener("terroir:session-changed", recheck);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let settled = false;
    const settle = (load: PurchasingLoad) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setAnswer({ asked, load });
    };
    const timer = setTimeout(() => { settle({ kind: "unavailable" }); controller.abort(); }, READ_LIMIT_MS);
    const selection = asked.businessId && asked.venueId ? { businessId: asked.businessId, venueId: asked.venueId } : undefined;
    void loadPurchasing(selection, asked.days, controller.signal).then(settle);
    return () => { settled = true; clearTimeout(timer); controller.abort(); };
  }, [asked]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const load = answer?.asked === asked ? answer.load : null;

  if (load?.kind === "signed-out") {
    return <div className={CARD}><p className="text-control text-ink">Sign in to see purchasing.{" "}
      <Link className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 focus-ring" href="/pilot">Sign in</Link></p></div>;
  }
  if (load?.kind === "denied") {
    return <div className={CARD}><p className="text-control text-ink">This account doesn’t have access to this venue. Choose another venue from the menu, or ask an owner to check your role.</p></div>;
  }
  if (load?.kind === "bad-link") {
    return <div className={CARD}><p className="text-control text-ink">This link doesn’t name a venue Terroir can open. Choose a venue from the menu.</p></div>;
  }
  if (load?.kind === "choices") return <VenueChoices contexts={load.contexts} />;

  let body: ReactNode;
  let stamp: string | null = null;
  if (load === null) body = <div className={CARD}><p role="status" className="text-control text-ink-soft">Adding up the last {days} days…</p></div>;
  else if (load.kind === "loaded") {
    const { data } = load;
    // Typing belongs to one account at one venue. Another account or venue starts clean.
    const owner = `${data.actorUserId}:${data.scope.tenantId}:${data.scope.venueId}`;
    stamp = `${data.context.venueName}, as of ${timeWords(data.asOf)}`;
    body = <PurchasingList data={data} view={kept?.owner === owner ? kept.view : EMPTY_VIEW} onView={(view) => setKept({ owner, view })} />;
  } else if (load.kind === "withheld") body = <Problem message={load.message} onRetry={load.canRetry ? retry : undefined} />;
  else if (load.kind === "access-changed") body = <Problem message={load.message} onRetry={retry} />;
  else body = <Problem message="Purchasing can’t load right now, so nothing here says what is running low. Nothing has changed in your stock." onRetry={retry} />;

  // The period stays in every state here: when there is too much history, a shorter one is the way on.
  return (
    <div className="flex min-w-0 flex-col gap-lg">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-sm">
        <PeriodChoice days={days} onChange={setDays} />
        {/* Stays through a reload, so someone on a keyboard keeps their place. */}
        {load === null || load.kind === "loaded" ? <PressButton size="sm" onClick={retry}>Refresh</PressButton> : null}
      </div>
      {stamp ? <p className="break-words text-body-sm text-ink-soft">{stamp}. Days are 24 hours back from then. Waste and count changes are kept apart from what was poured.</p> : null}
      {body}
    </div>
  );
}
