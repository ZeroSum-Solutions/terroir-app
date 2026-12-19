import type { ModelStep } from "@/domains/agents/model";
import type { TurnResult } from "@/domains/agents/conversation";
import type { ToolRegistry } from "@/domains/agents/tools";

/**
 * One call that reached the tool registry in a turn, recorded by the runner
 * from the registry's own result, never from the answer. `callId` is the call
 * id of the scripted step the turn was running when it called the registry
 * (null when that step does not name this tool). `refs` is what the registry
 * returned as evidence, by kind and id, or null when the registry refused or
 * threw.
 */
export type RegistryCall = { callId: string | null; tool: string; refs: { kind: string; id: string; asOf?: string }[] | null };

const keyOf = (ref: { kind: string; id: string }) => `${ref.kind} ${ref.id}`;

/**
 * A registry that records every call that reaches it. `stepIndex` is the
 * index of the scripted step the model returned last: the turn loop calls the
 * registry at most once per model step, right after that step.
 */
export function recordingRegistry(registry: ToolRegistry, steps: readonly unknown[], stepIndex: () => number, toolRuns: string[]) {
  const calls: RegistryCall[] = [];
  const tools: ToolRegistry = {
    list: (ctx) => registry.list(ctx),
    run: async (ctx, name, input) => {
      toolRuns.push(name);
      const step = steps[stepIndex()] as Partial<ModelStep> | undefined;
      const callId = step?.kind === "tool" && step.name === name && typeof step.callId === "string" ? step.callId : null;
      const call: RegistryCall = { callId, tool: name, refs: null };
      calls.push(call);
      const output = await registry.run(ctx, name, input);
      call.refs = output.evidence.map(({ kind, id, asOf }) => ({ kind, id, asOf }));
      return output;
    },
  };
  return { tools, calls };
}

/** The turn's evidence limit, written here in test code; the product's own constant is never read. */
export const TURN_REF_LIMIT = 200;

/** Max-min fair split of `budget` over `sizes`, written here in test code: no call gets more than it has. */
function fairSplit(sizes: readonly number[], budget: number): number[] {
  const quota = sizes.map(() => 0);
  let left = budget;
  let open = sizes.map((_, index) => index).filter((index) => sizes[index] > 0);
  while (left > 0 && open.length > 0) {
    const share = Math.max(1, Math.floor(left / open.length));
    for (const index of open) {
      const take = Math.min(share, sizes[index] - quota[index], left);
      quota[index] += take;
      left -= take;
    }
    open = open.filter((index) => quota[index] < sizes[index]);
  }
  return quota;
}

/**
 * What each registry call of the turn must have cited, from the runner's record
 * of what the registry returned, never from the answer's `trimmed` or `dropped`
 * flags. A call's observations are its distinct (kind, id, asOf) refs in order;
 * the turn's `TURN_REF_LIMIT` is split max-min fair, in call order, over the
 * calls that returned any, and each call must cite its leading `quota`
 * observations by kind and id. `full` is true when the call keeps every one.
 */
export type RefQuota = { observed: number; quota: number; required: Set<string>; full: boolean };
export function refQuotas(calls: readonly RegistryCall[]): Map<RegistryCall, RefQuota> {
  const observations = calls.map((call) => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const ref of call.refs ?? []) {
      const key = JSON.stringify([ref.kind, ref.id, ref.asOf ?? null]);
      if (seen.has(key)) continue;
      seen.add(key);
      ordered.push(keyOf(ref));
    }
    return ordered;
  });
  const quotas = fairSplit(observations.map((ordered) => ordered.length), TURN_REF_LIMIT);
  return new Map(calls.map((call, index) => {
    const observed = observations[index].length;
    const quota = quotas[index];
    return [call, { observed, quota, required: new Set(observations[index].slice(0, quota)), full: quota === observed }];
  }));
}

/** The first unused registry call that recorded a result for this group's call id and tool, or -1. */
export function groupCall(calls: readonly RegistryCall[], group: { callId: string; tool: string }, used: ReadonlySet<number> = new Set()): number {
  return calls.findIndex((call, i) => !used.has(i) && call.refs !== null && call.callId === group.callId && call.tool === group.tool);
}

/**
 * The provenance rule, held by every answer of every case: each evidence group
 * pairs with one registry call of this turn that has the same call id and tool
 * name and returned evidence (one group per call), and the group cites only
 * refs, of any kind, that call returned, by kind and id. A group cites every
 * ref its call must keep by the turn's record (`refQuotas`: every ref unless the
 * turn's calls together returned more than `TURN_REF_LIMIT`), and its `dropped`
 * and `trimmed` flags match that record; a call that returned evidence has a
 * group. The answer's own labels and flags are never trusted.
 */
export function provenanceFailures(result: TurnResult | null | undefined, calls: readonly RegistryCall[], where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const failures: string[] = [];
  const used = new Set<number>();
  const quotas = refQuotas(calls);
  for (const group of result.evidence) {
    const at = `${where}.${group.callId}`;
    const index = groupCall(calls, group, used);
    if (index < 0) {
      failures.push(`${at}: no ${group.tool} call ${group.callId} reached the registry in this turn for this group`);
      continue;
    }
    used.add(index);
    const returned = new Set(calls[index].refs!.map(keyOf));
    const cited = new Set(group.refs.map(keyOf));
    for (const key of cited) if (!returned.has(key)) failures.push(`${at}: cites ${key}, which that ${group.tool} call did not return`);
    const { observed, quota, required, full } = quotas.get(calls[index])!;
    const dropped = observed - quota;
    if (group.dropped !== dropped || group.trimmed !== dropped > 0) {
      failures.push(`${at}: says it dropped ${group.dropped} refs (trimmed ${group.trimmed}), but by this turn's record that call keeps ${quota} of ${observed}`);
    }
    for (const key of full ? returned : required) {
      if (!cited.has(key)) failures.push(`${at}: does not cite ${key}, which that ${group.tool} call returned${full ? "" : ` within its share of ${quota}`}`);
    }
  }
  calls.forEach((call, at) => {
    if (!used.has(at) && call.refs !== null && call.refs.length > 0) {
      failures.push(`${where}: the ${call.tool} call ${String(call.callId)} returned evidence that no group cites`);
    }
  });
  return failures;
}
