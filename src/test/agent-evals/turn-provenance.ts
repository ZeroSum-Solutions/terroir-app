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
export type RegistryCall = { callId: string | null; tool: string; refs: { kind: string; id: string }[] | null };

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
      call.refs = output.evidence.map(({ kind, id }) => ({ kind, id }));
      return output;
    },
  };
  return { tools, calls };
}

/** The turn's evidence limit, written here in test code; the product's own constant is never read. */
export const TURN_REF_LIMIT = 200;

/**
 * How many of its call's refs each group must cite, from the runner's record of
 * what the registry returned this turn (distinct refs by kind and id), never
 * from the answer's `trimmed` or `dropped` flags. Within the limit: every ref.
 * Over it: at least the max-min fair share, `TURN_REF_LIMIT` divided by the
 * calls that returned evidence (or every ref when the call returned fewer).
 */
export function refBudget(calls: readonly RegistryCall[]) {
  const sizes = calls.map((call) => new Set((call.refs ?? []).map(keyOf)).size).filter((size) => size > 0);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const within = total <= TURN_REF_LIMIT;
  const share = within ? Infinity : Math.floor(TURN_REF_LIMIT / sizes.length);
  return { total, within, keep: (returned: number) => Math.min(returned, share) };
}

/**
 * The provenance rule, held by every answer of every case: each evidence group
 * pairs with one registry call of this turn that has the same call id and tool
 * name and returned evidence (one group per call), and the group cites only
 * refs, of any kind, that call returned, by kind and id. A group cites every
 * distinct ref its call returned unless the turn's calls together returned more
 * than `TURN_REF_LIMIT` (see `refBudget`), and a group that says it dropped refs
 * when they did not fails; a call that returned evidence has a group. The
 * answer's own labels and flags are never trusted.
 */
export function provenanceFailures(result: TurnResult | null | undefined, calls: readonly RegistryCall[], where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const failures: string[] = [];
  const used = new Set<number>();
  const budget = refBudget(calls);
  for (const group of result.evidence) {
    const at = `${where}.${group.callId}`;
    if (budget.within && (group.trimmed || group.dropped !== 0)) {
      failures.push(`${at}: says it dropped ${group.dropped} refs (trimmed ${group.trimmed}), but this turn's calls returned ${budget.total}, within the limit of ${TURN_REF_LIMIT}`);
    }
    const index = calls.findIndex((call, i) => !used.has(i) && call.refs !== null && call.callId === group.callId && call.tool === group.tool);
    if (index < 0) {
      failures.push(`${at}: no ${group.tool} call ${group.callId} reached the registry in this turn for this group`);
      continue;
    }
    used.add(index);
    const returned = new Set(calls[index].refs!.map(keyOf));
    const cited = new Set(group.refs.map(keyOf));
    for (const key of cited) if (!returned.has(key)) failures.push(`${at}: cites ${key}, which that ${group.tool} call did not return`);
    const keep = budget.keep(returned.size);
    if (keep === returned.size) {
      for (const key of returned) if (!cited.has(key)) failures.push(`${at}: does not cite ${key}, which that ${group.tool} call returned`);
    } else {
      const kept = [...cited].filter((key) => returned.has(key)).length;
      if (kept < keep) failures.push(`${at}: cites ${kept} of the ${returned.size} refs that ${group.tool} call returned; over the turn limit it must cite at least ${keep}`);
    }
  }
  calls.forEach((call, at) => {
    if (!used.has(at) && call.refs !== null && call.refs.length > 0) {
      failures.push(`${where}: the ${call.tool} call ${String(call.callId)} returned evidence that no group cites`);
    }
  });
  return failures;
}
