"use client";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { WeightRequest } from "@/domains/custody/weight/contract";
import { proposeWeightPour, type WeightResult } from "@/domains/custody/weight/proposal";
import styles from "../pilot-flow.module.css";

export type WeightPourReviewCardProps = {
  scope: WeightRequest["scope"];
  bottle: WeightRequest["bottle"];
  bottleLabel?: string;
  wineType: WeightRequest["wineType"];
  baseline: WeightRequest["baseline"];
  previous: WeightRequest["previous"];
  defaultClosureDg?: number;
  disabled?: boolean;
  onApplyManualMl: (pourMl: number) => void;
};

type Evaluation = { rawGrams: string; result: WeightResult };

function formatDecigrams(dg: number): string {
  const whole = Math.floor(Math.abs(dg) / 10);
  const tenth = Math.abs(dg) % 10;
  return `${dg < 0 ? "-" : ""}${whole}.${tenth} g`;
}

function baselineSummary(baseline: WeightRequest["baseline"]): string {
  if (!baseline) return "No tare or sealed baseline recorded";
  if (baseline.kind === "tare") return `Tare baseline: ${formatDecigrams(baseline.emptyDg)} empty`;
  return `Sealed baseline: ${formatDecigrams(baseline.sealedDg)} sealed (${baseline.statedMl} ml)`;
}

function refusalMessage(reason: Extract<WeightResult, { kind: "refused" }>["reason"], priorGrams: string): string {
  switch (reason) {
    case "reading_increased":
      return `Scale weight is heavier than the prior reading (${priorGrams} g). Re-weigh the bottle or enter a manual ml pour.`;
    case "invalid_reading":
      return "Enter a valid positive weight in grams with at most one decimal place (for example, 1094 or 1094.5).";
    case "outside_capacity":
      return "Weight falls outside this bottle's plausible empty-to-full range. Check the bottle and baseline, or enter a manual ml pour.";
    case "stale_version":
      return "Bottle state changed since the last read. Reload stock before weighing.";
    case "bottle_not_open":
      return "This bottle is not open. Open it before recording a weight-based pour.";
    case "previous_volume_mismatch":
      return "Bottle remaining volume no longer matches the prior weighing. Enter a manual ml pour instead.";
    case "implausible_tare":
    case "not_recorded_sealed":
    case "capacity_mismatch":
      return "Bottle baseline is incomplete or implausible for this format. Enter a manual ml pour instead.";
    default:
      return `Could not calculate pour (${reason}). Enter a manual ml pour instead.`;
  }
}

function changeOnlyMessage(result: Extract<WeightResult, { kind: "change_only" }>): string {
  const drop = formatDecigrams(result.changeDg);
  if (result.reason === "unknown_density") {
    return `Weight dropped by ${drop} (change-only). Wine density is unknown, so ml cannot be derived automatically — enter a manual ml pour instead.`;
  }
  if (result.reason === "missing_baseline") {
    return `Weight dropped by ${drop} (change-only). No tare or sealed baseline is recorded, so ml cannot be derived automatically — enter a manual ml pour instead.`;
  }
  return `Weight changed by ${drop}, which rounds to 0 ml poured. No pour proposal to apply.`;
}

function makeReadingId(previousReadingId: string): string {
  const candidate = crypto.randomUUID();
  return candidate.toLowerCase() === previousReadingId.toLowerCase() ? crypto.randomUUID() : candidate;
}

/** Mobile-first scale-weight review card powered by the real custody weight calculator. */
export function WeightPourReviewCard({
  scope,
  bottle,
  bottleLabel,
  wineType,
  baseline,
  previous,
  defaultClosureDg = 0,
  disabled = false,
  onApplyManualMl,
}: WeightPourReviewCardProps) {
  const inputId = useId();
  const [grams, setGrams] = useState("");
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const readingIdRef = useRef<string | null>(null);

  const trimmed = grams.trim();

  useEffect(() => {
    if (!trimmed) return;
    let active = true;
    readingIdRef.current ??= makeReadingId(previous.readingId);
    const request: WeightRequest = {
      scope,
      bottle,
      wineType,
      baseline,
      previous,
      reading: {
        bottleId: bottle.bottleId,
        readingId: readingIdRef.current,
        grams: trimmed,
        closureDg: defaultClosureDg,
        expectedVersion: bottle.stateVersion,
      },
      intent: "observe",
    };
    proposeWeightPour(request).then((result) => {
      if (active) setEvaluation({ rawGrams: trimmed, result });
    });
    return () => { active = false; };
  }, [scope, bottle, wineType, baseline, previous, defaultClosureDg, trimmed]);

  const activeResult = trimmed && evaluation?.rawGrams === trimmed ? evaluation.result : null;
  const proposal = activeResult?.kind === "proposal" ? activeResult : null;
  const missingDataNotice = !baseline
    ? "No tare or sealed baseline is stored for this bottle: weighing reports mass change only and requires manual ml entry."
    : wineType === "unknown"
      ? "Wine density is unknown for this bottle: weighing reports mass change only and requires manual ml entry."
      : null;

  function handleReset() {
    readingIdRef.current = null;
    setGrams("");
    setEvaluation(null);
  }

  return (
    <section
      aria-label="Weight-based pour review"
      className="flex min-w-0 flex-col gap-md rounded-card border border-rule bg-surface p-lg shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <h3 className="font-serif text-lg text-ink">Scale weight review</h3>
        <span className={`${styles.mono} rounded-pill border border-rule-strong/70 bg-surface-raised px-3 py-1 text-xs font-medium text-ink-soft`}>
          {bottle.remainingMl} / {bottle.capturedCapacityMl} ml
        </span>
      </div>

      {bottleLabel ? <p className="text-sm font-medium text-ink">{bottleLabel}</p> : null}

      <p className={`${styles.mono} rounded-lg border border-rule bg-surface-raised p-sm text-xs text-ink-soft`}>
        Prior reading: {previous.grams} g · {baselineSummary(baseline)}
      </p>

      {missingDataNotice ? (
        <p role="note" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink-soft">
          {missingDataNotice}
        </p>
      ) : null}

      <label htmlFor={inputId} className="flex flex-col gap-xs">
        <span className="text-sm font-medium text-ink">Current scale weight (g)</span>
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="e.g. 1094.0"
          disabled={disabled}
          value={grams}
          aria-invalid={activeResult?.kind === "refused" ? true : undefined}
          onChange={(event) => {
            readingIdRef.current = null;
            setGrams(event.target.value);
          }}
          className="min-h-11 w-full rounded-pill border border-rule-strong bg-surface-raised px-md text-base text-ink transition-colors hover:border-mark/50 focus:bg-surface focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled"
        />
      </label>

      {proposal ? (
        <div role="status" className="flex flex-col gap-xs rounded-lg border border-rule-strong bg-surface-raised p-sm shadow-sm">
          <p className={`${styles.mono} text-base font-medium text-ink`}>
            Proposed pour: {proposal.evidence.pourMl} ml · Remaining: {proposal.evidence.reading.remainingMl} ml
          </p>
          <p className="text-xs text-ink-soft">
            Nominal {proposal.evidence.wineType} density ({(proposal.evidence.densityMgPerMl / 1000).toFixed(2)} g/ml,{" "}
            {proposal.evidence.densityMgPerMl} mg/ml — uncalibrated estimate). Review before applying to manual ml.
          </p>
        </div>
      ) : null}

      {activeResult?.kind === "change_only" ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink">
          {changeOnlyMessage(activeResult)}
        </p>
      ) : null}

      {activeResult?.kind === "refused" ? (
        <p role="alert" className={styles.riskNote}>
          {refusalMessage(activeResult.reason, previous.grams)}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-sm">
        <PressButton
          tone="primary"
          disabled={disabled || !proposal}
          onClick={() => { if (proposal) onApplyManualMl(proposal.evidence.pourMl); }}
        >
          {proposal ? `Apply ${proposal.evidence.pourMl} ml pour` : "Apply pour"}
        </PressButton>
        <PressButton disabled={disabled || (!grams && !evaluation)} onClick={handleReset}>
          Reset
        </PressButton>
      </div>
    </section>
  );
}
