import { ToolRefusal, type FoundWineRow, type ToolScope, type WineFactSource, type WineFindings, type WineKnowledgeReadPort, type WineStatement } from "@/domains/agents/tools";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { DiscoverAccessError } from "@/domains/pilot/advice/limits";
import { findWines, inStock, type LeftOutWine, type WineMatch } from "@/domains/wine-knowledge/find-wines";
import { asTyped, nameIndex, plainText } from "@/domains/wine-knowledge/name-match";
import { PAIRING_GUIDE } from "@/domains/wine-knowledge/pairing-guide";
import type { FactSource } from "@/domains/wine-knowledge/recorded-facts";
import { isFiller } from "@/domains/wine-knowledge/vocabulary";
import type { CitedReason } from "@/domains/wine-knowledge/weigh-wine";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readAdviceCandidates } from "@/adapters/pilot/wine-advice-read";
import { withoutPrices } from "./wine-knowledge-port.prices";

const sourcesOf = (sources: readonly FactSource[]): WineFactSource[] => sources.map(({ assertionId, sourceKind, observedAt }) => ({ assertionId, sourceKind, observedAt }));
const statement = ({ basis, text, sources }: CitedReason): WineStatement => ({ basis, text, sources: sourcesOf(sources) });

/** The words of a request that are on the label. The ranking gives back a whole request when it names a wine, and here that can be a sentence. */
function wordsOnLabel(wine: AdviceCandidate, query: string): string[] {
  const index = nameIndex(wine);
  const words = query.split(/\s+/).map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "")).filter((word) => {
    const plain = plainText(word).split(" ").filter(Boolean);
    return plain.length > 0 ? plain.every((part) => index.words.has(part) && !isFiller(part)) : word !== "" && index.label.includes(asTyped(word));
  });
  return words.length > 0 ? [words.join(" ")] : [];
}

const RESTS_ON_FACTS: ReadonlySet<LeftOutWine["reason"]> = new Set(["grapes_unclear", "sources_disagree", "recorded_otherwise", "does_not_suit"]);
/** The recorded facts behind leaving a wine out. "Does not suit" names no field: the guide weighed style, sweetness and body. */
function leftOutSources(wine: AdviceCandidate, { reason, fields }: LeftOutWine): WineFactSource[] {
  if (!RESTS_ON_FACTS.has(reason)) return [];
  const weighed = fields.length > 0 ? fields : (["style", "sweetness", "body"] as const);
  return sourcesOf(wine.evidence.filter(({ facts }) => weighed.some((field) => field === "grapes" ? facts.grapes.length > 0 : facts[field] !== null)));
}

/** The ranking Discover uses, in the agent tools' words. It reads nothing and leaves out every source's free-text reference. */
export function rankWines(candidates: readonly AdviceCandidate[], query: string, scope: Pick<ToolScope, "businessId" | "venueId">, observedAt: string): WineFindings {
  const { asked, prices } = withoutPrices(query);
  const at = { businessId: scope.businessId, venueId: scope.venueId };
  const stock = candidates.filter(inStock);
  const byId = new Map(stock.map((wine) => [wine.packageId, wine]));
  const named = (packageId: string) => {
    const { producerName, wineName, vintageKind, vintageYear, volumeMl } = byId.get(packageId)!;
    return { ...at, packageId, producerName, wineName, vintageKind, vintageYear, volumeMl };
  };
  const row = (match: WineMatch): FoundWineRow => {
    const { sealedPackages, openBottles } = byId.get(match.packageId)!;
    return {
      ...named(match.packageId), sealedPackages, openBottles,
      foundBy: match.kind === "suggested" ? "recorded_facts" : "label_only", matchedOnLabel: [...new Set(match.matchedName.flatMap((said) => said === asked.trim() ? wordsOnLabel(byId.get(match.packageId)!, said) : [said]))],
      reasons: match.reasons.map(statement), cautions: match.cautions.map(statement),
      conflicts: match.disagreements.map(({ field, text, sources }) => ({ field, text, sources: sourcesOf(sources) })),
      unknown: match.unknown, grapesUnclear: match.grapesUnclear,
    };
  };
  const search = findWines(stock, asked, { question: true });
  return {
    ...at, observedAt, winesInStock: stock.length, winesWithFacts: stock.filter((wine) => wine.evidence.length > 0).length,
    understood: search.understood, notUsed: [...prices, ...search.notUsed], unclear: search.unclear, didYouMean: search.didYouMean, unchecked: [...prices, ...search.unchecked],
    guide: search.usesGuide ? { label: PAIRING_GUIDE.label, version: PAIRING_GUIDE.version } : null,
    missing: search.nearest?.missing ?? [],
    wines: (search.nearest?.matches ?? search.matches).map(row),
    leftOut: search.leftOut.map((left) => ({ ...named(left.packageId), reason: left.reason, sources: leftOutSources(byId.get(left.packageId)!, left) })),
  };
}

/**
 * Backs the `find_wines` tool over the caller's OWN authenticated client, with
 * the read Discover uses. Stock and facts are read once per scope and turn, so
 * every question in a turn is answered from one moment.
 */
export function createWineKnowledgePort(client: ReceivingDb, now: () => Date): WineKnowledgeReadPort {
  type Read = { candidates: AdviceCandidate[]; observedAt: string };
  const reads = new Map<string, Promise<Read>>();
  const read = async (scope: ToolScope): Promise<Read> => {
    const observedAt = now().toISOString();
    try {
      const candidates = await readAdviceCandidates(client, { actorUserId: scope.actorUserId, actorId: scope.actorId, tenantId: scope.businessId, venueId: scope.venueId });
      return { candidates, observedAt };
    } catch (error) {
      // A row from somewhere else is a refusal, never an empty or a partial answer.
      if (error instanceof Error && error.message === "advice_scope_mismatch") throw new ToolRefusal("scope_mismatch", "A record from another venue was returned and refused.");
      if (error instanceof DiscoverAccessError) throw new ToolRefusal("forbidden", "Access to this venue's stock has ended.");
      throw error;
    }
  };
  return {
    async findWines(scope, query) {
      const key = [scope.actorUserId, scope.actorId, scope.businessId, scope.venueId].join(":");
      let pending = reads.get(key);
      if (pending === undefined) { pending = read(scope); reads.set(key, pending); }
      const { candidates, observedAt } = await pending;
      return rankWines(candidates, query, scope, observedAt);
    },
  };
}
