"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { DEFAULT_WINDOW_DAYS, type WindowDays } from "@/domains/analytics/market/history";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { loadPurchasing, purchasingHref, type PurchasingFigures, type PurchasingLoad, type VenueSelection } from "./purchasing-api";
import { PurchasingList, type ListView } from "./purchasing-list";
import { timeInSentence } from "./purchasing-words";
import { useCostCheck } from "./use-cost-check";

const CARD = "rounded-card border border-rule bg-surface p-lg shadow-card";
const PERIODS: readonly WindowDays[] = [7, 28, 90];
const EMPTY_VIEW: ListView = { query: "", open: null };
/** A read that never answers must not leave the screen saying "working" for ever. */
export const READ_LIMIT_MS = 45_000;

function PeriodChoice({ days, onChange }: { days: WindowDays; onChange: (days: WindowDays) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-pill border border-rule bg-surface-sunken/85 p-1">
      {PERIODS.map((option) => (
        // The ring sits outside the pill: drawn inside, it is the same colour as the chosen one and can't be seen.
        <button key={option} type="button" aria-pressed={days === option} onClick={() => onChange(option)}
          className={`min-h-11 rounded-pill px-3.5 text-body-sm font-medium tracking-tight transition-colors duration-150 focus-ring ${days === option
            ? "[background:var(--t-merlot-gradient)] text-white [box-shadow:var(--t-shadow-merlot)]" : "text-ink-soft hover:bg-surface/80 hover:text-ink"}`}>
          {option} days
        </button>
      ))}
    </div>
  );
}

function Problem({ message }: { message: string }) {
  return <div role="alert" className={CARD}><p className="min-w-0 text-control text-ink">{message}</p></div>;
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

function withoutCosts(data: PurchasingFigures): PurchasingFigures {
  return { ...data, rows: data.rows.map((row) => ({ ...row, cost: undefined })) };
}

/** What stands in for the whole screen, period and all, when there is no venue to show figures for. */
function replacesScreen(load: PurchasingLoad): ReactNode {
  switch (load.kind) {
    case "signed-out": return <div className={CARD}><p className="text-control text-ink">Sign in to see purchasing.{" "}
      <Link className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 focus-ring" href="/pilot">Sign in</Link></p></div>;
    case "denied": return <div className={CARD}><p className="text-control text-ink">This account doesn’t have access to this venue. Choose another venue from the menu, or ask an owner to check your role.</p></div>;
    case "bad-link": return <div className={CARD}><p className="text-control text-ink">This link doesn’t name a venue Terroir can open. Choose a venue from the menu.</p></div>;
    case "choices": return <VenueChoices contexts={load.contexts} />;
    default: return null;
  }
}

/** What one venue is running low on. Read only: every figure comes from the purchasing read. */
export function PurchasingClient({ initialScope }: { initialScope?: VenueSelection }) {
  const businessId = initialScope?.businessId, venueId = initialScope?.venueId;
  const [days, setDays] = useState<WindowDays>(DEFAULT_WINDOW_DAYS);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState(0);
  // A new object for each question, so an answer to an earlier one, even for the same venue, is never shown.
  const asked = useMemo(() => ({ businessId, venueId, days, attempt, session }), [businessId, venueId, days, attempt, session]);
  const [answer, setAnswer] = useState<{ asked: typeof asked; load: PurchasingLoad; costsRefused?: true } | null>(null);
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
    // An empty id is a broken link, not "no venue chosen": it goes to the server, which refuses it.
    const selection = asked.businessId !== undefined && asked.venueId !== undefined ? { businessId: asked.businessId, venueId: asked.venueId } : undefined;
    void loadPurchasing(selection, asked.days, controller.signal).then(settle);
    return () => { settled = true; clearTimeout(timer); controller.abort(); };
  }, [asked]);

  const load = answer?.asked === asked ? answer.load : null;
  /** The server stopped giving costs to this person: every cost in the answer on screen goes, not only the margin. */
  const dropCosts = useCallback(() => setAnswer((now) => now?.load.kind === "loaded"
    ? { ...now, costsRefused: true, load: { ...now.load, data: withoutCosts(now.load.data) } } : now), []);
  /** More than cost is gone, or someone else is signed in: the screen clears and asks again, with nothing open. */
  const recheckAccess = useCallback(() => {
    setKept((now) => now && { ...now, view: { ...now.view, open: null } });
    setSession((value) => value + 1);
  }, []);
  const figures = load?.kind === "loaded" ? load.data : null;
  // Typing belongs to one account at one venue. Another account or venue starts clean.
  const owner = figures && `${figures.actorUserId}:${figures.scope.tenantId}:${figures.scope.venueId}`;
  const view = kept && kept.owner === owner ? kept.view : EMPTY_VIEW;
  const check = useCostCheck(asked, figures, view.open, dropCosts, recheckAccess);
  /** Set by a press on a control above the list, until its answer arrives. */
  const pressed = useRef(false);
  const notice = useRef<HTMLDivElement>(null);
  const retry = useCallback(() => { pressed.current = true; setAttempt((value) => value + 1); }, []);
  const choosePeriod = useCallback((next: WindowDays) => { pressed.current = true; setDays(next); }, []);

  useEffect(() => {
    if (load === null) return;
    // Some answers replace the controls too. Whoever pressed one is taken to what replaced it, unless they have moved on.
    if (pressed.current && document.activeElement === document.body) notice.current?.focus();
    pressed.current = false;
  }, [load]);

  const replaced = load && replacesScreen(load);
  if (replaced) return <div ref={notice} tabIndex={-1} className="rounded-card focus-ring">{replaced}</div>;

  let body: ReactNode;
  let stamp: string | null = null;
  let failed = false;
  if (load === null) body = <div className={CARD}><p role="status" className="text-control text-ink-soft">Adding up the last {days} days…</p></div>;
  else if (load.kind === "loaded" && owner) {
    const { data } = load;
    stamp = `${data.context.venueName}, as of ${timeInSentence(data.asOf)}`;
    body = <PurchasingList data={data} check={check} view={view} onView={(view) => setKept({ owner, view })} />;
  } else {
    // Asking again does not help with too much history, so that answer does not suggest it.
    failed = load.kind !== "withheld" || load.canRetry;
    body = <Problem message={load.kind === "withheld" || load.kind === "access-changed" ? load.message
      : "Purchasing can’t load right now, so nothing here says what is running low. Nothing has changed in your stock."} />;
  }

  // The period stays in every state here: when there is too much history, a shorter one is the way on.
  return (
    <div className="flex min-w-0 flex-col gap-lg">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-sm">
        <PeriodChoice days={days} onChange={choosePeriod} />
        {/* One button in every state here, so someone on a keyboard keeps their place through a reload or a failed read. */}
        <PressButton size="sm" onClick={retry}>{failed ? "Try again" : "Refresh"}</PressButton>
      </div>
      {stamp ? <p className="break-words text-body-sm text-ink-soft">{stamp}. Days are 24 hours back from then. Waste and count changes are kept apart from what was poured.</p> : null}
      {load && answer?.costsRefused ? <Problem message="Your access changed, so costs and margins are no longer shown." /> : null}
      {body}
    </div>
  );
}
