"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { opaqueDigest } from "@/lib/observability/opaque-digest";
import {
  BOUNDARY_LINK_SECONDARY,
  BoundaryShell,
  DRAFT_SAFETY_NOTE,
} from "./boundaries/recovery-shell";

type PilotErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

/**
 * Pilot App Router error boundary.
 *
 * Intentionally never renders `error.message` or `error.stack`, so stack traces,
 * upstream URLs, credentials, or tenant identifiers cannot leak into the
 * rendered document. The digest is shown only in Next's own hash form (see
 * `opaqueDigest`); the server log carries the same value as its reference.
 */
export default function PilotError({ error, reset }: PilotErrorProps) {
  const reference = opaqueDigest(error);
  return (
    <BoundaryShell heading="We could not finish loading this view">
      <section
        role="alert"
        aria-live="assertive"
        className="space-y-md rounded-card border border-edge bg-surface p-lg"
      >
        <p className="text-control text-ink">
          Something interrupted this workspace view before it finished updating.
          Try again, or return to your workspace home to pick up where you left
          off.
        </p>
        <p className="rounded-lg border border-rule bg-surface-raised px-md py-sm text-body-sm text-ink-soft">
          {DRAFT_SAFETY_NOTE}
        </p>
        {reference ? (
          <p className="text-body-sm text-ink-soft">
            If this keeps happening, give this reference to whoever looks after
            Terroir for you: <span className="select-all text-ink">{reference}</span>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-sm pt-xs">
          <PressButton
            tone="primary"
            className="min-h-11"
            onClick={() => reset()}
          >
            Try again
          </PressButton>
          <Link href="/pilot" className={BOUNDARY_LINK_SECONDARY}>
            Back to workspace
          </Link>
        </div>
      </section>
    </BoundaryShell>
  );
}
