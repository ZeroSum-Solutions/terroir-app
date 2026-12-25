import { afterEach, describe, expect, it, vi } from "vitest";
import { PHYSICAL_ERRORS } from "@/adapters/pilot/physical-ledger";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { createServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { sendPhysicalRequest } from "./physical-client-api";
import { refusalKind, refusalNotice } from "./physical-refusals";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

/** Every code the ledger can refuse with, and what the service screen makes of it. */
const EXPECTED: Record<(typeof PHYSICAL_ERRORS)[number], "stale" | "conflict" | null> = {
  // Sent as 400 and 403, never as a refusal of the entry's own state.
  PHYSICAL_COMMAND_INVALID: null, PHYSICAL_PERMISSION_DENIED: null,
  PHYSICAL_OPERATION_CONFLICT: "conflict", PHYSICAL_IDENTITY_MISMATCH: "conflict", PHYSICAL_LOT_UNAVAILABLE: "conflict",
  PHYSICAL_STALE_STATE: "stale", PHYSICAL_INSUFFICIENT_VOLUME: "stale", PHYSICAL_EXPLICIT_WASTE_REQUIRED: "stale",
  PHYSICAL_REVERSAL_INVALID: "stale", PHYSICAL_COUNT_STALE_CUTOFF: "stale",
  PHYSICAL_COUNT_STOCK_MOVED: "stale", PHYSICAL_COUNT_SUPERSEDED: "stale",
  PHYSICAL_COUNT_DELIVERY_REVERSED: "stale",
  WRITE_OFF_UNAVAILABLE: "stale", POUR_COMP_UNAVAILABLE: "stale", POUR_COMP_UNDONE: "stale",
  POUR_COMP_EXISTS: "stale", POUR_COMP_LINKED: "stale",
};
const operationKey = id(70);
const request: PhysicalRequest = { version: 1, actorUserId: id(90), scope, operationKey, action: "service",
  command: createServiceCommand(bottle, scope, { operationKey, kind: "pour", amountMl: 1 }) };
afterEach(() => vi.unstubAllGlobals());

describe("what a refusal means for the entry", () => {
  it.each(PHYSICAL_ERRORS.map((code) => [code, EXPECTED[code]] as const))("%s is %s", async (code, kind) => {
    expect(refusalKind(code)).toBe(kind);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code, message: "x" }, { status: 409 })));
    const told = refusalNotice(code) ? { refusalCode: code } : {};
    expect(await sendPhysicalRequest(request)).toEqual({ kind: kind ?? "uncertain", ...told });
  });
  it("has words of its own only for a refused undo, setup or count, claims no cause for certain and never says to enter it again", () => {
    expect(PHYSICAL_ERRORS.filter(code => refusalNotice(code))).toEqual(["PHYSICAL_REVERSAL_INVALID", "PHYSICAL_COUNT_STALE_CUTOFF", "PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_DELIVERY_REVERSED", "PHYSICAL_LOT_UNAVAILABLE"]);
    expect(refusalNotice("toString")).toBeUndefined(); expect(refusalNotice(undefined)).toBeUndefined();
    // The same code answers an undo whose pour isn't found, so a count or a change since is only ever possible.
    expect(refusalNotice("PHYSICAL_REVERSAL_INVALID")).toBe("Not recorded: this can’t be undone. The bottle may have been counted or changed since. Discard this to see stock as it is now.");
    expect(refusalNotice("PHYSICAL_COUNT_STALE_CUTOFF")).toBe("Not recorded: something in this count changed after you started counting. Press Discard and reload stock, then Clear this closed count, and count it again.");
    expect(refusalNotice("PHYSICAL_COUNT_STOCK_MOVED")).toBe("Not recorded: stock of this wine at this place changed after you started counting, for example a delivery was entered. Press Discard and reload stock, then Clear this closed count, and count it again.");
    expect(refusalNotice("PHYSICAL_COUNT_SUPERSEDED")).toBe("Not recorded: a newer count of this delivery at this place was recorded after you started. Press Discard and reload stock, then Clear this closed count, and count it again.");
    expect(refusalNotice("PHYSICAL_COUNT_DELIVERY_REVERSED")).toBe("Not recorded: a delivery in this count was taken back or replaced, so bottles can’t be added to it. Press Discard and reload stock, then Clear this closed count, and count what is on the shelf.");
    expect(refusalNotice("PHYSICAL_LOT_UNAVAILABLE")).toBe("This setup was refused and added no bottles: these bottles can’t be set up here, or there are more than 1,000 in one delivery. Discard this to see stock as it is now.");
  });
  it("never guesses about a code it does not know", () => {
    for (const code of ["PHYSICAL_UNAVAILABLE", "toString", ""]) expect(refusalKind(code)).toBeNull();
  });
});
