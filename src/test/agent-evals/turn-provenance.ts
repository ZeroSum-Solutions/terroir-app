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

/**
 * The provenance rule, held by every answer of every case: each evidence group
 * pairs with one registry call of this turn that has the same call id and tool
 * name and returned evidence (one group per call), and the group cites only
 * refs, of any kind, that call returned, by kind and id. A group that dropped
 * nothing cites every distinct ref its call returned, and a call that returned
 * evidence has a group. The answer's own labels are never trusted.
 */
export function provenanceFailures(result: TurnResult | null | undefined, calls: readonly RegistryCall[], where = "evidence"): string[] {
  if (result?.kind !== "answer") return [];
  const failures: string[] = [];
  const used = new Set<number>();
  for (const group of result.evidence) {
    const index = calls.findIndex((call, at) => !used.has(at) && call.refs !== null && call.callId === group.callId && call.tool === group.tool);
    if (index < 0) {
      failures.push(`${where}.${group.callId}: no ${group.tool} call ${group.callId} reached the registry in this turn for this group`);
      continue;
    }
    used.add(index);
    const returned = new Set(calls[index].refs!.map(keyOf));
    const cited = new Set(group.refs.map(keyOf));
    for (const key of cited) if (!returned.has(key)) failures.push(`${where}.${group.callId}: cites ${key}, which that ${group.tool} call did not return`);
    if (!group.trimmed && group.dropped === 0) {
      for (const key of returned) if (!cited.has(key)) failures.push(`${where}.${group.callId}: does not cite ${key}, which that ${group.tool} call returned`);
    }
  }
  calls.forEach((call, at) => {
    if (!used.has(at) && call.refs !== null && call.refs.length > 0) {
      failures.push(`${where}: the ${call.tool} call ${String(call.callId)} returned evidence that no group cites`);
    }
  });
  return failures;
}
