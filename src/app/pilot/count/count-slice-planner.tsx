"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { startTransition, useEffect, useMemo, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createCountPlan, type CountPlan } from "@/domains/custody/count-plan";
import { editCountPlan, readCountPlan, replaceResolvedCountPlan, skipCountSlice } from "@/domains/custody/count-plan-recovery";
import { countSelectorKeys, type ExactCountSelector } from "@/domains/custody/count-selector";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { operationStorage } from "../service/use-physical-operation";
import { clearClosedCountRecords } from "./count-close";
import { coverageWords, planProblem } from "./count-coverage-words";
import { identityDetails, placeName, stockFacts, type StockFacts } from "./count-groups";
import { plural, timeInSentence, shortRef } from "../service/service-words";

const REASONS: Record<string, string> = {
  "Open bottle: count remaining ml": "Open bottle: count the ml left.",
  "Unprepared stock: prepare physical identities separately before counting": "Not set up yet: set these bottles up on Service (needs Service access) before counting them.",
  "Above 1000 packages at this exact place: separate supported work is required": "More than 1000 bottles in one place: too many to count here.",
  "Sealed bottles without a sealed lot/location balance": "These sealed bottles have no total here, so they can’t be counted yet.",
  "Sealed lot/location: count whole packages": "Sealed bottles: count how many there are.",
};
const STATUS: Record<string, string> = { planned: "ready to start", active: "in progress", complete: "done", retired: "set aside", rejected: "set aside" };
type Target = CountPlan["targets"][number];
/** One line to count: an open bottle, or every delivery of one package at one place that is in the same part. */
type PlanLine = { targets: Target[]; part: number | null; quantity: number; details: string };
/** The saved plan names lots one by one. Current stock says which are the same package; a lot it no longer has stays on its own. */
function planLines(plan: CountPlan, facts: StockFacts): PlanLine[] {
  const parts = new Map(plan.slices.flatMap(slice => countSelectorKeys(slice.selector).map(key => [key, slice.index] as const)));
  const lines = new Map<string, PlanLine>();
  for (const target of plan.targets) {
    // Left out: a sealed bottle is already in its place's sealed total, and a finished one has nothing to count.
    if (target.disposition === "excluded") continue;
    const identity = facts.identities.get(target.lotId), part = parts.get(target.key) ?? null;
    const key = target.kind === "lot" && part !== null && identity ? `${part}:${identity.packageId}:${target.custodyLocationId}` : target.key;
    const line = lines.get(key);
    if (line) { line.targets.push(target); line.quantity += target.quantity; }
    else lines.set(key, { targets: [target], part, quantity: target.quantity, details: identity ? identityDetails(identity) : "" });
  }
  return [...lines.values()];
}
function lineState(line: PlanLine, current: number | undefined): string {
  return line.part === null ? "Can’t be counted here" : line.part === current ? "In this part" : "In another part";
}
/** The saved label holds the place's name only, so a name two places share gets the ref its heading in the count has. */
function namesake(target: Target, facts: StockFacts): ReactNode {
  const shared = facts.namesakes.get(target.custodyLocationId);
  return shared && target.label.startsWith(`${shared.label} · `) ? <p>At {placeName(shared.label, target.custodyLocationId, facts)}</p> : null;
}
const expected = (line: PlanLine) => line.targets[0].kind === "bottle" ? `${line.quantity} ml expected` : `${plural(line.quantity, "sealed bottle")} expected`;

export function CountSlicePlanner({ data, settled, stockCurrent, disabled, begin }: { data: StockWorkspace; /** Changes when the saved plan may have moved on. */ settled?: unknown; stockCurrent: boolean; disabled: boolean;
  begin: (selector: ExactCountSelector, operationKey: string, expectedRaw: string) => void }) {
  const accessCurrent = useWorkspaceAccess();
  const [state, setState] = useState<{ plan: CountPlan; raw: string | null } | null>(null);
  const [error, setError] = useState("");
  const facts = useMemo(() => stockFacts(data), [data]);
  useEffect(() => {
    try {
      const saved = readCountPlan(operationStorage(), data.actorUserId, data.scope);
      const plan = saved.plan ?? createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      startTransition(() => { setState({ plan, raw: saved.raw }); setError(""); });
    } catch { startTransition(() => setError("The count plan saved on this device can’t be read, so a count can’t start. It hasn’t been changed.")); }
  }, [data, settled]);
  function review(checked: boolean) {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = { ...state.plan, slices: state.plan.slices.map(slice => slice.index === state.plan.currentIndex ? { ...slice, reviewed: checked } : slice) };
      const raw = editCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch (caught) { setError(planProblem(caught, "The plan changed in another tab or couldn’t be saved. Reload the page before starting.")); }
  }
  function replan() {
    if (!accessCurrent() || !state || disabled) return;
    try {
      const plan = createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      clearClosedCountRecords(operationStorage(), data.actorUserId, data.scope);
      const raw = replaceResolvedCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch (caught) { setError(planProblem(caught, "Finish or set aside every part before planning a new count. Nothing was changed.")); }
  }
  /** A plan nobody has started yet names no count on the server, so it can take in what changed since. */
  const unstarted = !!state && state.plan.currentIndex === 0 && state.plan.slices.every(slice => slice.status === "planned");
  function planAgain() {
    if (!accessCurrent() || !state || !unstarted || disabled) return;
    try {
      const plan = createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      const raw = editCountPlan(operationStorage(), plan, state.raw); setState({ plan, raw }); setError("");
    } catch (caught) { setError(planProblem(caught, "The plan couldn’t be made again. It changed in another tab, or a count is being started from it. Reload the page.")); }
  }
  /** The next part is left out of this count, so the parts after it can still be counted. */
  function setAside() {
    if (!accessCurrent() || !state || disabled) return;
    try { setState(skipCountSlice(operationStorage(), state.plan, state.raw)); setError(""); }
    catch (caught) { setError(planProblem(caught, "The plan changed in another tab or couldn’t be saved. Reload the page before starting.")); }
  }
  if (!state || error) return <p role="status" className="text-control text-risk-ink">{error || "Loading the count plan…"}</p>;
  const { plan } = state; const slice = plan.slices[plan.currentIndex];
  const lines = planLines(plan, facts), countable = lines.filter(line => line.part !== null);
  const included = countable.filter(line => line.part === slice?.index).length, skipped = lines.length - countable.length;
  const counted = countable.filter(line => plan.slices[line.part!].status === "complete").length;
  const coverage = coverageWords(plan, data, skipped, stockCurrent);
  return <section aria-label="Count plan" className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
    <h3 className="font-serif text-subheading">Start a count</h3>
    {slice ? <p className="text-body-lg">Part {slice.index + 1} of {plan.slices.length} · {plural(included, "line")} · {STATUS[slice.status] ?? slice.status}</p>
      : <p role="status" className="text-control">{plan.slices.length ? "Every part of this count is done or set aside." : "Nothing here can be counted yet."}</p>}
    <p className="text-control">{counted} of {plural(countable.length, skipped ? "countable line" : "line")} counted so far. Stock as of {timeInSentence(plan.observedAt)}.</p>
    <p className="text-control text-ink-soft">{plan.slices.length > 1 ? "Larger stock is counted in parts, place by place, and each part is recorded on its own. " : ""}{coverage.words} Refreshing the page keeps this plan.</p>
    {coverage.changed && slice ? unstarted ? <PressButton disabled={disabled} onClick={planAgain}>Plan again from current stock</PressButton>
      : <p className="text-control text-ink-soft">Finish or set aside the parts of this plan, then plan a new count to take the changes in.</p> : null}
    {slice && <><label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" data-count-slice-review checked={slice.reviewed} disabled={disabled || slice.status !== "planned"} onChange={event => review(event.target.checked)} />{skipped ? "I looked over what’s in this part and what isn’t counted." : "I looked over what’s in this part."}</label>
      <PressButton tone="primary" disabled={disabled || !slice.reviewed || state.raw === null || slice.status !== "planned"} onClick={() => { if (accessCurrent() && state.raw) begin(slice.selector, slice.beginOperationKey, state.raw); }}>Start counting ({plural(included, "line")})</PressButton>
      {plan.slices.length > 1 && slice.status === "planned" ? <PressButton disabled={disabled} onClick={setAside}>Set this part aside</PressButton> : null}</>}
    {!slice && <PressButton disabled={disabled} onClick={replan}>Plan a new count from current stock</PressButton>}
    <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">What’s in this count ({plural(lines.length, "line")})</summary>
      <div className="space-y-sm">{lines.map(line => { const target = line.targets[0]; return <article key={target.key} className="min-w-0 rounded-card border border-rule p-sm text-control">
        <p>{target.label}</p>{namesake(target, facts)}{line.details ? <p>{line.details}</p> : null}<p>{expected(line)} · {lineState(line, slice?.index)}</p>
        <p className="text-ink-soft">{REASONS[target.reason] ?? target.reason}</p>
        {line.targets.length > 1 ? <p className="text-ink-soft">{plural(line.targets.length, "delivery", "deliveries")}, counted together.</p>
          : <p className="font-mono text-ink-soft">Ref {shortRef(target.bottleId ?? target.lotId)}</p>}
      </article>; })}</div>
    </details>
  </section>;
}
