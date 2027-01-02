import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { demoBottles } from "../collection/demo";
import { bottleReceiptSchema, type BottleCommand } from "./port";

/** The bottle as the step before left it. */
function after({ answerTo }: DemoSoFar, step: string) {
  const { command: { bottleId }, state } = bottleReceiptSchema.parse(answerTo(`bottles/${step}`));
  if (!state) throw new Error(`${step} changed no stock`);
  return { bottleId, expectedVersion: state.version, remainingMl: state.remainingMl };
}
const pour = (before: string, amountMl: number): DemoStep<BottleCommand>["command"] => (soFar) => ({ kind: "pour", ...after(soFar, before), amountMl });

/**
 * The one red was bought, moved, put in the rack, opened and finished, so its page shows a whole life. One white is still open.
 * The server sets the time of each step, so all of it happens within a minute.
 */
export const demo: DemoStep<BottleCommand>[] = [
  { name: "red_opened", by: "mira", command: (soFar) => ({ kind: "open", bottleId: demoBottles(soFar, "one_red")[0], expectedVersion: 1, preservation: "none" }) },
  { name: "red_first_glasses", by: "mira", command: pour("red_opened", 450) },
  { name: "red_last_glasses", by: "mira", command: pour("red_first_glasses", 300) },
  { name: "red_finished", by: "mira", command: (soFar) => { const { bottleId, expectedVersion } = after(soFar, "red_last_glasses"); return { kind: "close", bottleId, expectedVersion }; } },
  { name: "white_opened", by: "mira", command: (soFar) => ({ kind: "open", bottleId: demoBottles(soFar, "three_whites")[0], expectedVersion: 0, preservation: "vacuum" }) },
  { name: "white_one_glass", by: "mira", command: pour("white_opened", 150) },
];
