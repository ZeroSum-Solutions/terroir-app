import { codePointLength } from "@/domains/pilot/receiving/text-rules";
import { CLAIM_WORDS_MAX, OUT_REASONS, type OutReason, type OwnBottle } from "@/domains/pilot/bottles/port";

import { tidy } from "./claim-check";
import type { Checked } from "./command-form";

/** Why it can't be taken out, or null when it can. Only a sealed bottle leaves whole. An open one is poured, thrown away and finished. */
export const whyItStays = ({ state, gone }: Pick<OwnBottle, "state" | "gone">) =>
  (gone ? "It is no longer in your collection, so it can’t be taken out." : state.status !== "sealed" ? "It isn’t sealed any more. Only a sealed bottle can be taken out." : null);
const isReason = (reason: string): reason is OutReason => Object.hasOwn(OUT_REASONS, reason);

/** `seen` is the bottle that is on screen. */
export function checkOut(form: FormData, { bottleId, state }: Pick<OwnBottle, "bottleId" | "state">): Checked {
  const reason = String(form.get("reason") ?? ""), note = tidy(String(form.get("note") ?? ""));
  const problems = {
    ...(isReason(reason) ? {} : { reason: "Choose why it leaves." }), ...(reason === "other" && note === null ? { note: "Say why." } : {}),
    ...(note !== null && codePointLength(note) > CLAIM_WORDS_MAX ? { note: `Use at most ${CLAIM_WORDS_MAX} characters.` } : {}),
  };
  return isReason(reason) && Object.keys(problems).length === 0 ? { command: { kind: "take_out", bottleId, expectedVersion: state.version, reason, note } } : { problems };
}
