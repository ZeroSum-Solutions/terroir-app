import { historyFromTurns, runTurn, turnResultMessage, type StoredTurn, type TurnContext, type TurnInput, type TurnResult } from "@/domains/agents/conversation";
import type { ProposalWriter } from "@/domains/agents/ports";
import { countProposalViewSchema, type CountIntent, type CountProposalWriter } from "@/domains/agents/proposal";
import { countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { COUNT_TOOL_CAPABILITIES, createReadToolRegistry } from "@/domains/agents/tools";
import { BUSINESS, fakePorts, id, VENUE, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { createGuidedDemoModel } from "./index";

export const ALL_CAPABILITIES = [...COUNT_TOOL_CAPABILITIES, "can_receive"];

type Say = { capabilities?: string[]; entity?: TurnContext["screen"]["entity"]; tools?: TurnInput["tools"]; maxRows?: number; canSeeCost?: boolean };

/**
 * One guided conversation over the real turn loop and read tools. Each turn
 * sees only what the store would give it: the person's words and the replies,
 * clipped and stripped as they are in production.
 */
export function guidedConversation(data: FakeData) {
  const stored: StoredTurn[] = [];
  const counts: CountIntent[] = [];
  const receives: Parameters<ProposalWriter["propose"]>[1][] = [];
  const writer: ProposalWriter & CountProposalWriter = {
    async propose(scope, request) {
      receives.push(structuredClone(request));
      return proposalView({ id: request.id, businessId: scope.businessId, venueId: scope.venueId });
    },
    async proposeCount(scope, intent) {
      counts.push(structuredClone(intent));
      const items = intent.items.map((item) => (item.kind === "bottle"
        ? { kind: "bottle" as const, bottleId: item.bottleId, lotId: id(301), wineName: "Wine", locationLabel: "Rack 1", capturedCapacityMl: 750, expectedRemainingMl: 450, countedRemainingMl: item.countedRemainingMl, stateVersion: 1 }
        : { kind: "sealed" as const, lotId: item.lotId, custodyLocationId: item.custodyLocationId, wineName: "Wine", locationLabel: "Rack 1", expectedPackages: 4, countedPackages: item.countedPackages, postingVersion: 1 }));
      const bottleCount = items.filter((item) => item.kind === "bottle").length;
      return countProposalViewSchema.parse(countProposalView({ id: intent.proposalId, operationKey: intent.operationKey, businessId: scope.businessId, venueId: scope.venueId, items,
        summary: { itemCount: items.length, bottleCount, sealedCount: items.length - bottleCount, venueName: "Demo Venue", undoRestoresWithNewBottles: false } }));
    },
  };
  async function say(message: string, options: Say = {}): Promise<{ result: TurnResult; text: string; reads: string[] }> {
    const turn = stored.length + 1;
    const result = await runTurn({
      context: {
        version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: options.capabilities ?? ALL_CAPABILITIES, grantRevision: "g-1" },
        place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" }, screen: { route: "/pilot/stock", ...(options.entity ? { entity: options.entity } : {}) },
        conversation: { id: id(90), turn }, limits: { maxToolCalls: 4, maxRows: options.maxRows ?? 50, canSeeCost: options.canSeeCost ?? false }, policyRevision: "p-1",
      },
      message, history: historyFromTurns(stored, turn), model: createGuidedDemoModel(), tools: options.tools ?? createReadToolRegistry(fakePorts(data).ports), writer,
    });
    const text = turnResultMessage(result);
    stored.push({ turn, personText: message, status: "answered", replyText: text } as StoredTurn);
    return { result, text, reads: "reads" in result ? (result.reads ?? []).map((read) => read.tool) : [] };
  }
  /** A message the store kept but nobody was answered on: the turn failed, or never finished. */
  const lose = (message: string, status: "failed" | "pending" = "failed") => {
    stored.push({ turn: stored.length + 1, personText: message, status, replyText: status === "failed" ? "The assistant couldn’t finish that." : null } as StoredTurn);
  };
  return { say, lose, counts, receives, data };
}

/** Says each message in turn, and gives every reply with what was prepared for checking. */
export async function converse(messages: string[], data: FakeData, options: Say = {}) {
  const chat = guidedConversation(data);
  const texts: string[] = [], reads: string[][] = [];
  for (const message of messages) {
    const said = await chat.say(message, options);
    texts.push(said.text); reads.push(said.reads);
  }
  return {
    chat, texts, reads, last: texts.at(-1)!, counts: chat.counts.map((count) => count.items),
    receives: chat.receives.map(({ payload }) => { const sent = payload as { packageId: string; packageCount: string; sourceRef: string }; return [sent.packageId, sent.packageCount, sent.sourceRef] as const; }),
  };
}
