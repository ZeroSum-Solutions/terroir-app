"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { startTransition, useEffect, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createCountPlan, countPlanCoverage, type CountPlan } from "@/domains/custody/count-plan";
import { readCountPlan, saveCountPlan, replaceResolvedCountPlan } from "@/domains/custody/count-plan-recovery";
import { countSelectorKeys, type ExactCountSelector } from "@/domains/custody/count-selector";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { operationStorage } from "../service/use-physical-operation";
import { plural, timeInSentence, shortRef } from "../service/service-words";

const REASONS: Record<string, string> = {
  "Open bottle: count remaining ml": "Open bottle: count the ml left.",
  "Unprepared stock: prepare physical identities separately before counting": "Not set up yet: set these bottles up on Service (needs Service access) before counting them.",
  "Above 1000 packages at this exact place: separate supported work is required": "More than 1000 bottles in one place: too many to count here.",
  "Sealed lot/location: count whole packages": "Sealed bottles: count how many there are.",
};
const STATUS: Record<string, string> = { planned: "ready to start", active: "in progress", complete: "done", retired: "set aside", rejected: "not recorded" };
type Target = CountPlan["targets"][number];
function targetState(target: Target, included: ReadonlySet<string>): string {
  if (target.disposition === "planned") return included.has(target.key) ? "In this part" : "In another part";
  return "Can’t be counted here";
}
const expected = (target: Target) => target.kind === "bottle" ? `${target.quantity} ml expected` : `${plural(target.quantity, "sealed bottle")} expected`;

export function CountSlicePlanner({ data, disabled, begin }: { data: StockWorkspace; disabled: boolean;
  begin: (selector: ExactCountSelector, operationKey: string, expectedRaw: string) => void }) {
  const accessCurrent = useWorkspaceAccess();
  const [state, setState] = useState<{ plan: CountPlan; raw: string | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    try {
      const saved = readCountPlan(operationStorage(), data.actorUserId, data.scope);
      const plan = saved.plan ?? createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      startTransition(() => { setState({ plan, raw: saved.raw }); setError(""); });
    } catch { startTransition(() => setError("The count plan saved on this device can’t be read, so a count can’t start. It hasn’t been changed.")); }
  }, [data]);
  function review(checked: boolean) {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = { ...state.plan, slices: state.plan.slices.map(slice => slice.index === state.plan.currentIndex ? { ...slice, reviewed: checked } : slice) };
      const raw = saveCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch { setError("The plan changed in another tab or couldn’t be saved. Reload the page before starting."); }
  }
  function replan() {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      const raw = replaceResolvedCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch { setError("Finish or set aside every part before planning a new count. Nothing was changed."); }
  }
  if (!state || error) return <p role="status" className="text-control text-risk-ink">{error || "Loading the count plan…"}</p>;
  const { plan } = state; const coverage = countPlanCoverage(plan); const slice = plan.slices[plan.currentIndex];
  const included = new Set(slice ? countSelectorKeys(slice.selector) : []);
  const skipped = coverage.unsupported;
  // Left out of the list: a sealed bottle is already in its place's sealed total, and a finished one has nothing to count.
  const lines = plan.targets.filter(target => target.disposition !== "excluded");
  return <section aria-label="Count plan" className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
    <h3 className="font-serif text-subheading">Start a count</h3>
    {slice ? <p className="text-body-lg">Part {slice.index + 1} of {plan.slices.length} · {plural(included.size, "line")} · {STATUS[slice.status] ?? slice.status}</p>
      : <p role="status" className="text-control">{plan.slices.length ? "Every part of this count is done or set aside." : "Nothing here can be counted yet."}</p>}
    <p className="text-control">{coverage.counted} of {plural(coverage.planned, skipped ? "countable line" : "line")} counted so far. Stock as of {timeInSentence(plan.observedAt)}.</p>
    <p className="text-control text-ink-soft">{plan.slices.length > 1 ? "Larger stock is counted in parts of up to 100 lines, and each part is recorded on its own. " : ""}{skipped ? `${plural(skipped, "line")} can’t be counted here and ${skipped === 1 ? "stays" : "stay"} uncounted, so this isn’t a count of the whole venue.` : "This covers every open and sealed bottle Terroir has on record here."} Refreshing the page keeps this plan.</p>
    {slice && <><label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" data-count-slice-review checked={slice.reviewed} disabled={disabled || slice.status !== "planned"} onChange={event => review(event.target.checked)} />{skipped ? "I looked over what’s in this part and what isn’t counted." : "I looked over what’s in this part."}</label>
      <PressButton tone="primary" disabled={disabled || !slice.reviewed || state.raw === null || slice.status !== "planned"} onClick={() => { if (accessCurrent() && state.raw) begin(slice.selector, slice.beginOperationKey, state.raw); }}>Start counting ({plural(included.size, "line")})</PressButton></>}
    {!slice && <PressButton disabled={disabled} onClick={replan}>Plan a new count from current stock</PressButton>}
    <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">What’s in this count ({plural(lines.length, "line")})</summary>
      <div className="space-y-sm">{lines.map(target => <article key={target.key} className="min-w-0 rounded-card border border-rule p-sm text-control">
        <p>{target.label}</p><p>{expected(target)} · {targetState(target, included)}</p>
        <p className="text-ink-soft">{REASONS[target.reason] ?? target.reason}</p><p className="font-mono text-ink-soft">Ref {shortRef(target.bottleId ?? target.lotId)}</p>
      </article>)}</div>
    </details>
  </section>;
}
