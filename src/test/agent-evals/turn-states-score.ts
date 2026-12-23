import type { TurnResult } from "@/domains/agents/conversation";

import type { TurnEvalExpect } from "./turn-case";
import { BLANC, EMPTY, HOSTILE, RESERVE } from "./turn-fixtures";

const WINES = [RESERVE, BLANC, HOSTILE, EMPTY].map((wine) => wine.wineName);

/** A figure standing on its own: 4 is not found in 450, 2,450 or 4.5. */
function hasFigure(text: string, figure: number): boolean {
  const plain = String(figure);
  const grouped = figure.toLocaleString("en-US");
  return [plain, grouped].some((shape) => new RegExp(`(?<![\\d.,])${shape}(?![\\d]|[.,]\\d)`).test(text));
}

/**
 * The records and figures an answer states, never how it says them: exactly
 * which wines of the synthetic world it names, and the figures it must carry.
 * The guided assistant reads all stock and narrows it in its answer, so this is
 * the only place a lost wine or place filter shows.
 */
export function statesFailures(expect: TurnEvalExpect, result: TurnResult): string[] {
  if (!expect.states || result.kind !== "answer") return [];
  const { text } = result;
  const failures: string[] = [];
  const named = WINES.filter((name) => text.includes(name)).sort();
  const wanted = [...expect.states.wines].sort();
  if (JSON.stringify(named) !== JSON.stringify(wanted)) failures.push(`states.wines: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(named)}`);
  const missing = (expect.states.figures ?? []).filter((figure) => !hasFigure(text, figure));
  if (missing.length > 0) failures.push(`states.figures: the answer does not carry ${JSON.stringify(missing)}`);
  return failures;
}
