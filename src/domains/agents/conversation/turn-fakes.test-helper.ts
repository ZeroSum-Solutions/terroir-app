import { APPROVAL, PACKAGE } from "../proposal-view.test-helper";
import type { ModelMessage, ModelStep, ModelToolSpec, TurnContext, TurnModel, TurnTools } from "./ports";
import { BUSINESS, MEMBER, USER, VENUE } from "./fake-desk.test-helper";

export {
  BUSINESS, DRAFT, FOREIGN_VENUE, MEMBER, OTHER_BUSINESS, OTHER_MEMBER, OTHER_USER, OTHER_VENUE, USER, VENUE,
  fakePerson, memoryProposals, preparedDraft, type FakeDraft, type FakeGrant, type FakePerson,
} from "./fake-desk.test-helper";
export const CONVERSATION = "c0000000-0000-0000-0000-000000000001";
export { APPROVAL, PACKAGE };

export function turnContext(overrides: { capabilities?: string[]; turn?: number; maxToolCalls?: number; venueId?: string } = {}): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities: overrides.capabilities ?? ["can_receive"], grantRevision: "g-1" },
    place: { businessId: BUSINESS, venueId: overrides.venueId ?? VENUE, timezone: "UTC" },
    screen: { route: "/pilot/today" },
    conversation: { id: CONVERSATION, turn: overrides.turn ?? 1 },
    limits: { maxToolCalls: overrides.maxToolCalls ?? 4, maxRows: 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

type Script = ModelStep | unknown | Error;

/** Plays scripted steps in order and records what the model was shown. */
export function scriptedModel(script: readonly Script[]): TurnModel & { seen: ModelMessage[][] } {
  const seen: ModelMessage[][] = [];
  let index = 0;
  return {
    seen,
    async next({ messages }) {
      seen.push(messages);
      const step = script[Math.min(index, script.length - 1)];
      index += 1;
      if (step instanceof Error) throw step;
      return step as ModelStep;
    },
  };
}

export const FIND_PACKAGE: ModelToolSpec = { name: "catalog.find", description: "Find a wine package.", inputJsonSchema: { type: "object" } };

/** A read tool that answers with one synthetic package, or throws on request. */
export function fakeTools(behaviour: "ok" | "throw" | "bad-shape" = "ok"): TurnTools & { runs: { name: string; input: unknown }[] } {
  const runs: { name: string; input: unknown }[] = [];
  return {
    runs,
    list: () => [FIND_PACKAGE],
    async run(_context, name, input) {
      runs.push({ name, input });
      if (behaviour === "throw") throw new Error("lookup failed");
      if (behaviour === "bad-shape") return { rows: [] } as never;
      return {
        data: { approvalId: APPROVAL, packageId: PACKAGE, wine: "Sample Reserve 2019", packageKind: "bottle" },
        evidence: [{ kind: "package", id: PACKAGE, label: "Sample Reserve 2019, 750 ml", asOf: "2026-12-01T10:00:00Z" }],
        truncated: false,
      };
    },
  };
}

/** Tools with a custom `run` (and optionally `list`), for fault and mutation cases. */
export function toolsRunning(
  run: (context: TurnContext, name: string, input: unknown) => unknown,
  list: (context: TurnContext) => ModelToolSpec[] = () => [FIND_PACKAGE],
): TurnTools {
  return { list, run: async (context, name, input) => run(context, name, input) as Awaited<ReturnType<TurnTools["run"]>> };
}
