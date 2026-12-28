import { finishCommands, preservationSchema, WASTE_REASONS, type OwnBottle, type StockCommand, type WasteReason } from "@/domains/pilot/bottles/port";

export type StockAction = "open" | "draw" | "finish";
export type StockField = "fate" | "reason" | "amount";
export type StockProblems = Partial<Record<StockField, string>>;
/** In the order of the form, so the first problem is the first field that needs work. */
export const STOCK_FIELDS: readonly StockField[] = ["fate", "reason", "amount"];

/** What can be recorded of a bottle as it is now, the likely thing first. */
export function stockActions({ state, gone, canService }: Pick<OwnBottle, "state" | "gone" | "canService">): StockAction[] {
  if (gone || !canService || state.status === "closed") return [];
  return [...(state.status === "sealed" ? ["open"] as const : state.remainingMl > 0 ? ["draw"] as const : []), "finish"];
}

const isReason = (reason: string): reason is WasteReason => Object.hasOwn(WASTE_REASONS, reason);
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
