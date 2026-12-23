"use client";
import { useEffect, useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { loadVarianceReview, type VarianceReviewLoad } from "./variance-review-api";
import { VARIANCE_CARD, VARIANCE_HEADING, VarianceReviewPanel } from "./variance-review-panel";

const FAILED: Record<Exclude<VarianceReviewLoad["kind"], "loaded">, string> = {
  "signed-out": "Sign in to compare your counts.",
  denied: "Your account can’t compare counts here. Ask the restaurant’s owner if you need it.",
  unavailable: "The counts couldn’t be compared just now. Stock and counts aren’t affected.",
  "other-account": "This comparison was for another account or venue, so it wasn’t shown.",
};

/**
 * The newest count comparison, read again each time `refreshes` goes up: the screen asks for fresh stock once a count
 * is recorded, and this doesn't wait for that stock to arrive. Only this person's comparison for this venue is ever
 * shown, and none from before the session was last checked, because access to sales may have been taken away.
 */
export function VarianceReviewLive({ actorUserId, scope, refreshes }: { actorUserId: string; scope: CustodyScope; refreshes: number }) {
  const { actorId, tenantId, venueId } = scope;
  const [attempt, setAttempt] = useState(0);
  const [checks, setChecks] = useState(0);
  const allowed = `${actorUserId}:${actorId}:${tenantId}:${venueId}:${checks}`;
  const question = useMemo(() => ({ allowed, refreshes, attempt }), [allowed, refreshes, attempt]);
  const [answer, setAnswer] = useState<{ question: typeof question; result: VarianceReviewLoad } | null>(null);
  useEffect(() => {
    const recheck = () => setChecks(value => value + 1);
    window.addEventListener("terroir:session-changed", recheck);
    return () => window.removeEventListener("terroir:session-changed", recheck);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void loadVarianceReview(actorUserId, { actorId, tenantId, venueId }, controller.signal).then(result => {
      if (!controller.signal.aborted) setAnswer({ question, result });
    });
    return () => controller.abort();
  }, [question, actorUserId, actorId, tenantId, venueId]);

  const waiting = answer?.question !== question;
  // While a newer comparison loads, the same person's last one stays, marked as being updated.
  const result = answer?.question.allowed === allowed ? answer.result : null;
  // Never disabled while waiting, so a keyboard keeps its place: pressing again only asks afresh.
  const again = () => setAttempt(value => value + 1);
  if (result?.kind === "loaded") {
    return <VarianceReviewPanel view={result.view} status={waiting ? "Comparing your counts again. This is the last comparison." : undefined}
      action={<PressButton onClick={again}>Compare counts again</PressButton>} />;
  }
  return <section aria-label={VARIANCE_HEADING} aria-busy={waiting} className={VARIANCE_CARD}>
    <h3 className="font-serif text-subheading">{VARIANCE_HEADING}</h3>
    <p role="status" className="mt-xs text-control">{waiting || !result ? "Comparing your counts…" : FAILED[result.kind]}</p>
    {result ? <PressButton className="mt-md" onClick={again}>Compare counts again</PressButton> : null}
  </section>;
}
