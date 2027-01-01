import {
  CLAIM_WORDS_MAX, finishCommands, OUT_REASONS, preservationSchema, WASTE_REASONS, type OutReason, type OwnBottle, type StockCommand, type WasteReason,
} from "@/domains/pilot/bottles/port";

export type StockAction = "open" | "draw" | "finish" | "out";
export type StockField = "fate" | "reason" | "note" | "amount";
export type StockProblems = Partial<Record<StockField, string>>;
/** In the order of the form, so the first problem is the first field that needs work. */
export const STOCK_FIELDS: readonly StockField[] = ["fate", "reason", "note", "amount"];

/** What can be recorded of a bottle as it is now, the likely thing first. Only a sealed one leaves whole, and that doesn't need the right to open and pour. */
export function stockActions({ state, gone, canService }: Pick<OwnBottle, "state" | "gone" | "canService">): StockAction[] {
  if (gone || state.status === "closed") return [];
  const isSealed = state.status === "sealed";
  return [...(canService ? [...(isSealed ? ["open"] as const : state.remainingMl > 0 ? ["draw"] as const : []), "finish"] as const : []), ...(isSealed ? ["out"] as const : [])];
}

const isReason = (reason: string): reason is WasteReason => Object.hasOwn(WASTE_REASONS, reason);
const isOutReason = (reason: string): reason is OutReason => Object.hasOwn(OUT_REASONS, reason);
/** A tab and the breaks that some programs paste are a space. Other control characters than a new line go, and half letters. Null when nothing is left. */
const tidy = (typed: string) => typed.replace(/[\t\v\f\u0085]/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
function amountProblem(typed: string, remainingMl: number): string | null {
  const amount = Number(typed);
  if (!/^\d{1,6}$/.test(typed) || amount === 0) return "Write how many millilitres, like 150.";
  return amount > remainingMl ? `Write at most ${remainingMl} ml.` : null;
}

/** The commands for what the form says, in the order in which they are sent, or what is still wrong with it. */
export function checkStock(action: StockAction, bottle: Pick<OwnBottle, "bottleId" | "state" | "gone">, form: FormData): { commands: StockCommand[] } | { problems: StockProblems } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const { bottleId, state: { version: expectedVersion, remainingMl } } = bottle;
  if (action === "open") return { commands: [{ kind: "open", bottleId, expectedVersion, preservation: preservationSchema.parse(text("preservation")) }] };
  if (action === "out") {
    const reason = text("reason"), note = tidy(text("note"));
    const problems: StockProblems = {
      ...(isOutReason(reason) ? {} : { reason: "Choose why it leaves." }), ...(reason === "other" && note === null ? { note: "Say why." } : {}),
      ...(note !== null && note.length > CLAIM_WORDS_MAX ? { note: `Use at most ${CLAIM_WORDS_MAX} characters.` } : {}),
    };
    return isOutReason(reason) && !problems.note ? { commands: [{ kind: "take_out", bottleId, expectedVersion, reason, note }] } : { problems };
  }
  // Nothing is left, so nothing is asked.
  if (remainingMl === 0) return { commands: finishCommands(bottle, { kind: "pour" }) };
  const [fate, reason, typed] = [text("fate"), text("reason"), text("amount").replace(/\s*ml$/i, "")];
  const wrong = action === "draw" ? amountProblem(typed, remainingMl) : null;
  const problems: StockProblems = {
    ...(fate === "pour" || fate === "waste" ? {} : { fate: "Choose what happened to the wine." }), ...(fate === "waste" && !isReason(reason) ? { reason: "Choose why." } : {}), ...(wrong ? { amount: wrong } : {}),
  };
  if (Object.keys(problems).length > 0) return { problems };
  const rest = fate === "waste" && isReason(reason) ? { kind: "waste", reason } as const : { kind: "pour" } as const;
  return { commands: action === "finish" ? finishCommands(bottle, rest) : [{ ...rest, bottleId, expectedVersion, remainingMl, amountMl: Number(typed) }] };
}
