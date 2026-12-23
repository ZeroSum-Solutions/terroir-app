"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createCountPlan, type CountPlan } from "@/domains/custody/count-plan";
import { readCountPlan } from "@/domains/custody/count-plan-recovery";
import { countSelectorKeys, type ExactCountSelector } from "@/domains/custody/count-selector";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { operationStorage } from "../service/use-physical-operation";
import { identityDetails, placeName, stockFacts, type StockFacts } from "./count-groups";
import { readPendingBatch } from "@/domains/custody/batch-move.recovery";
import { CountSetup } from "../service/batch-move/count-setup";
import { useBatchCommand } from "../service/batch-move/use-batch-command";
import { PLAN_TURN_BUSY, writeNewCountPlan } from "./count-plan-replace";
import { plural, timeInSentence, shortRef } from "../service/service-words";

const REASONS: Record<string, string> = {
  "Open bottle: count remaining ml": "Open bottle: count the ml left.",
  "Unprepared stock: prepare physical identities separately before counting": "Not set up yet: set these bottles up before counting them.",
  "Above 1000 packages at this exact place: separate supported work is required": "More than 1000 bottles in one place: too many to count here.",
  "Sealed lot/location: count whole packages": "Sealed bottles: count how many there are.",
};
const UNANSWERED = "Waiting for an answer: these bottles may be set up already. Check again above first.";
const STATUS: Record<string, string> = { planned: "ready to start", active: "in progress", complete: "done", retired: "set aside", rejected: "not recorded" };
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

export function CountSlicePlanner({ data, disabled, refresh, begin }: { data: StockWorkspace; disabled: boolean; refresh?: () => void;
  begin: (selector: ExactCountSelector, operationKey: string, expectedRaw: string) => void }) {
  const accessCurrent = useWorkspaceAccess();
  const [state, setState] = useState<{ plan: CountPlan; raw: string | null } | null>(null);
  const [error, setError] = useState(""), [settingUp, setSettingUp] = useState(false), [waits, setWaits] = useState(false), [note, setNote] = useState("");
  const facts = useMemo(() => stockFacts(data), [data]);
  // Stock isn't refreshed when a set-up is recorded here: planning reads it afresh, and a refresh would pause access meanwhile.
  const setup = useBatchCommand("setup", data.actorUserId, data.scope, { stock: data, onElsewhere: refresh });
  const unanswered = useMemo(() => new Set(setup.pending?.action === "setup" ? setup.pending.command.lotIds : []), [setup.pending]);
  /** A plan made or started now could leave out bottles that are being set up. */
  const held = settingUp || setup.busy || setup.pending !== null;
  const latest = useRef(disabled);
  useEffect(() => { latest.current = disabled; });
  useEffect(() => {
    try {
      const saved = readCountPlan(operationStorage(), data.actorUserId, data.scope);
      const plan = saved.plan ?? createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString());
      startTransition(() => { setState({ plan, raw: saved.raw }); setError(""); });
    } catch { startTransition(() => setError("The count plan saved on this device can’t be read, so a count can’t start. It hasn’t been changed.")); }
  }, [data]);
  /** Saves a plan over the one shown, in one turn with every other tab. One write at a time: the next needs what this one saved. */
  const writing = useRef(false);
  async function write(plan: CountPlan, inPlace: boolean) {
    if (!state || writing.current) return;
    writing.current = true; setNote("");
    try {
      const raw = await writeNewCountPlan(operationStorage(), plan, state.raw, inPlace, () => accessCurrent() && !latest.current);
      setState({ plan, raw }); setError("");
    } finally { writing.current = false; }
  }
  function failed(error: unknown, message: string) {
    if (error instanceof Error && error.message === PLAN_TURN_BUSY) setNote("Another tab is sending something, so the plan wasn’t changed. Try again in a moment."); else setError(message);
  }
  async function review(checked: boolean) {
    if (!accessCurrent() || !state || disabled || held) return;
    try {
      const plan = { ...state.plan, slices: state.plan.slices.map(slice => slice.index === state.plan.currentIndex ? { ...slice, reviewed: checked } : slice) };
      await write(plan, true);
    } catch (error) { failed(error, "The plan changed in another tab or couldn’t be saved. Reload the page before starting."); }
  }
  async function replan() {
    if (!accessCurrent() || !state || disabled || held) return;
    try {
      await write(createCountPlan(data, () => crypto.randomUUID(), new Date().toISOString()), false);
    } catch (error) { failed(error, "Finish or set aside every part, and check any entry without an answer, before planning a new count. Nothing was changed."); }
  }
  /** A plan nobody has started yet names no count on the server, so it can take in what was just set up. */
  const unstarted = !!state && state.plan.currentIndex === 0 && state.plan.slices.every(slice => slice.status === "planned");
  const replaceable = !!state && (unstarted || state.plan.currentIndex === state.plan.slices.length);
  /** Answers with the deliveries this plan counts in full, or null when nothing was planned. */
  async function planWith(fresh: StockWorkspace): Promise<ReadonlySet<string> | null> {
    if (!accessCurrent() || latest.current || !state || !replaceable || writing.current) return null;
    try {
      const plan = createCountPlan(fresh, () => crypto.randomUUID(), new Date().toISOString());
      await write(plan, unstarted);
      const left = new Set(plan.targets.filter(target => target.disposition === "unsupported").map(target => target.lotId));
      return new Set(plan.targets.filter(target => target.disposition === "planned" && !left.has(target.lotId)).map(target => target.lotId));
    } catch { return null; }
  }
  function start(selector: ExactCountSelector, operationKey: string) {
    if (!accessCurrent() || !state?.raw || held || writing.current) return;
    // A set-up sent from another tab a moment ago may not have reached this screen yet.
    try { if (readPendingBatch("setup", data.actorUserId, data.scope)) { setWaits(true); return; } } catch { /* Unreadable: the count itself decides. */ }
    setWaits(false); begin(selector, operationKey, state.raw);
  }
  if (!state || error) return <p role="status" className="text-control text-risk-ink">{error || "Loading the count plan…"}</p>;
  const { plan } = state; const slice = plan.slices[plan.currentIndex];
  const lines = planLines(plan, facts), countable = lines.filter(line => line.part !== null);
  const included = countable.filter(line => line.part === slice?.index).length, skipped = lines.length - countable.length;
  const counted = countable.filter(line => plan.slices[line.part!].status === "complete").length;
  return <><CountSetup data={data} setup={setup} disabled={disabled} canPlan={replaceable} onPlan={planWith} onWorking={setSettingUp} />
  <section aria-label="Count plan" className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
    <h3 className="font-serif text-subheading">Start a count</h3>
    {slice ? <p className="text-body-lg">Part {slice.index + 1} of {plan.slices.length} · {plural(included, "line")} · {STATUS[slice.status] ?? slice.status}</p>
      : <p role="status" className="text-control">{plan.slices.length ? "Every part of this count is done or set aside." : "Nothing here can be counted yet."}</p>}
    <p className="text-control">{counted} of {plural(countable.length, skipped ? "countable line" : "line")} counted so far. Stock as of {timeInSentence(plan.observedAt)}.</p>
    <p className="text-control text-ink-soft">{plan.slices.length > 1 ? "Larger stock is counted in parts, place by place, and each part is recorded on its own. " : ""}{skipped ? `${plural(skipped, "line")} can’t be counted here and ${skipped === 1 ? "stays" : "stay"} uncounted, so this isn’t a count of the whole venue.` : "This covers every open and sealed bottle Terroir has on record here."} Refreshing the page keeps this plan.</p>
    {slice && <><label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" data-count-slice-review checked={slice.reviewed} disabled={disabled || held || slice.status !== "planned"} onChange={event => void review(event.target.checked)} />{skipped ? "I looked over what’s in this part and what isn’t counted." : "I looked over what’s in this part."}</label>
      <PressButton tone="primary" disabled={disabled || held || !slice.reviewed || state.raw === null || slice.status !== "planned"} onClick={() => start(slice.selector, slice.beginOperationKey)}>Start counting ({plural(included, "line")})</PressButton></>}
    {setup.pending && !setup.busy || waits ? <p role="status" className="text-control text-ink-soft">A set-up of deliveries is still waiting for an answer, so a count can’t start yet. Check again above first.</p> : null}
    {note ? <p role="status" className="text-control text-risk-ink">{note}</p> : null}
    {!slice && <PressButton disabled={disabled || held} onClick={() => void replan()}>Plan a new count from current stock</PressButton>}
    <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">What’s in this count ({plural(lines.length, "line")})</summary>
      <div className="space-y-sm">{lines.map(line => { const target = line.targets[0]; return <article key={target.key} className="min-w-0 rounded-card border border-rule p-sm text-control">
        <p>{target.label}</p>{namesake(target, facts)}{line.details ? <p>{line.details}</p> : null}<p>{expected(line)} · {lineState(line, slice?.index)}</p>
        <p className="text-ink-soft">{target.disposition === "unsupported" && unanswered.has(target.lotId) ? UNANSWERED : REASONS[target.reason] ?? target.reason}</p>
        {line.targets.length > 1 ? <p className="text-ink-soft">{plural(line.targets.length, "delivery", "deliveries")}, counted together.</p>
          : <p className="font-mono text-ink-soft">Ref {shortRef(target.bottleId ?? target.lotId)}</p>}
      </article>; })}</div>
    </details>
  </section></>;
}
