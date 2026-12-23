import type { TurnResult } from "@/domains/agents/conversation";

import { factsIn } from "./turn-answer-facts";
import type { TurnEvalExpect } from "./turn-case";
import { BLANC, EMPTY, HOSTILE, RESERVE } from "./turn-fixtures";

const WINES = [RESERVE, BLANC, HOSTILE, EMPTY].map((wine) => wine.wineName);

/** What is in `from` and not in `other`, counting repeats. */
function without(from: readonly string[], other: readonly string[]): string[] {
  const left = [...other];
  return from.filter((one) => { const at = left.indexOf(one); if (at >= 0) left.splice(at, 1); return at < 0; });
}

/**
 * What an answer tells the person: exactly which wines of the synthetic world
 * it names, and exactly its facts, the figures and the way it ends alike. The
 * guided assistant reads all stock and narrows it in its answer, so this is the
 * only place a lost wine or place filter shows.
 */
export function statesFailures(expect: TurnEvalExpect, result: TurnResult): string[] {
  if (!expect.states || result.kind !== "answer") return [];
  const { text } = result;
  const failures: string[] = [];
  const named = WINES.filter((name) => text.includes(name)).sort();
  const wanted = [...expect.states.wines].sort();
  if (JSON.stringify(named) !== JSON.stringify(wanted)) failures.push(`states.wines: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(named)}`);
  const stated = factsIn(text), missing = without(expect.states.facts, stated), extra = without(stated, expect.states.facts);
  if (missing.length > 0) failures.push(`states.facts: the answer does not say ${JSON.stringify(missing)}`);
  if (extra.length > 0) failures.push(`states.facts: the answer says ${JSON.stringify(extra)}, which the case does not expect`);
  return failures;
}
