"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { startTransition, useEffect, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createCountPlan, countPlanCoverage, type CountPlan } from "@/domains/custody/count-plan";
import { readCountPlan, saveCountPlan, replaceResolvedCountPlan } from "@/domains/custody/count-plan-recovery";
import { countSelectorKeys, type ExactCountSelector } from "@/domains/custody/count-selector";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { operationStorage } from "../service/use-physical-operation";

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
    } catch { startTransition(() => setError("Count plan recovery is corrupt or unavailable. Its retained bytes remain unchanged; no cutoff can start.")); }
  }, [data]);
  function review(checked: boolean) {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = { ...state.plan, slices: state.plan.slices.map(slice => slice.index === state.plan.currentIndex ? { ...slice, reviewed: checked } : slice) };
      const raw = saveCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch { setError("The plan changed or could not be retained. Reload before beginning a cutoff."); }
  }
  function replan() {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      const raw = replaceResolvedCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch { setError("Resolve every retained slice before replanning. Existing plans and sessions remain unchanged."); }
  }
  if (!state || error) return <p role="status" className="text-control text-risk-ink">{error || "Reading retained count plan…"}</p>;
  const { plan } = state; const coverage = countPlanCoverage(plan); const slice = plan.slices[plan.currentIndex];
  const included = new Set(slice ? countSelectorKeys(slice.selector) : []);
  return <section aria-label="Bounded count plan" className="space-y-md rounded-card border border-edge p-md">
    <h3 className="font-serif text-subheading">Review count slices</h3>
    <p className="text-control">Observed {plan.observedAt}. {coverage.observed} exact targets = {coverage.planned} planned + {coverage.unsupported} unsupported + {coverage.excluded} excluded.</p>
    <p className="text-control">{coverage.counted} of {coverage.planned} eligible targets counted. Each slice has its own cutoff and atomic count. This is not one atomic venue count.</p>
    <p className="text-control text-ink-soft">Refresh does not replace this retained plan. Unsupported and excluded targets remain uncounted; no full-venue completion is claimed.</p>
    {slice ? <p className="text-control">Slice {slice.index + 1} of {plan.slices.length} · {included.size} exact targets · {slice.status}</p>
      : <p role="status" className="text-control">{plan.slices.length ? "Every slice is explicitly resolved. Retired slices remain uncounted." : "No executable count targets in this observation."}</p>}
    <div className="space-y-sm">{plan.targets.map(target => <article key={target.key} className="min-w-0 rounded-card border border-edge p-sm text-control">
      <p>{target.label}</p><p>{target.quantity} {target.kind === "bottle" ? "ml observed" : "packages observed"} · {target.disposition === "planned" ? included.has(target.key) ? "Included in this slice" : "Included in another planned slice" : target.disposition}</p>
      <p className="text-ink-soft">{target.reason}</p><details><summary className="min-h-11 cursor-pointer py-sm focus-ring">Exact target identity</summary><p className="break-all font-mono">{target.key}</p></details>
    </article>)}</div>
    {slice && <><label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" data-count-slice-review checked={slice.reviewed} disabled={disabled || slice.status !== "planned"} onChange={event => review(event.target.checked)} />I reviewed every included target and all unsupported/excluded coverage.</label>
      <PressButton tone="primary" disabled={disabled || !slice.reviewed || state.raw === null || slice.status !== "planned"} onClick={() => { if (accessCurrent() && state.raw) begin(slice.selector, slice.beginOperationKey, state.raw); }}>Retain and begin count ({included.size} {included.size === 1 ? "entry" : "entries"})</PressButton></>}
    {!slice && <PressButton disabled={disabled} onClick={replan}>Explicitly replan from current observation</PressButton>}
  </section>;
}
