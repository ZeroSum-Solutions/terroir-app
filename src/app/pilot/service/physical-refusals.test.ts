import { afterEach, describe, expect, it, vi } from "vitest";
import { PHYSICAL_ERRORS } from "@/adapters/pilot/physical-ledger";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { createServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { sendPhysicalRequest } from "./physical-client-api";
import { refusalKind, refusalWords } from "./physical-refusals";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

/** Every code the ledger can refuse with, and what the service screen makes of it. */
const EXPECTED: Record<(typeof PHYSICAL_ERRORS)[number], "stale" | "conflict" | null> = {
  // Sent as 400 and 403, never as a refusal of the entry's own state.
  PHYSICAL_COMMAND_INVALID: null, PHYSICAL_PERMISSION_DENIED: null,
  PHYSICAL_OPERATION_CONFLICT: "conflict", PHYSICAL_IDENTITY_MISMATCH: "conflict",
  PHYSICAL_STALE_STATE: "stale", PHYSICAL_INSUFFICIENT_VOLUME: "stale", PHYSICAL_EXPLICIT_WASTE_REQUIRED: "stale",
  PHYSICAL_REVERSAL_INVALID: "stale", PHYSICAL_COUNT_STALE_CUTOFF: "stale", PHYSICAL_COUNT_DELIVERY_REVERSED: "stale",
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
    expect(await sendPhysicalRequest(request)).toMatchObject({ kind: kind ?? "uncertain" });
  });
  it("keeps the code only when the screen has words for it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "PHYSICAL_COUNT_DELIVERY_REVERSED", message: "x" }, { status: 409 })));
    expect(await sendPhysicalRequest(request)).toEqual({ kind: "stale", refusalCode: "PHYSICAL_COUNT_DELIVERY_REVERSED" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "PHYSICAL_COUNT_STALE_CUTOFF", message: "x" }, { status: 409 })));
    expect(await sendPhysicalRequest(request)).toEqual({ kind: "stale" });
    expect(refusalWords("PHYSICAL_COUNT_STALE_CUTOFF")).toBeUndefined(); expect(refusalWords("toString")).toBeUndefined(); expect(refusalWords(undefined)).toBeUndefined();
  });
  it("never tells anyone to count a reversed delivery as zero, or that stock changed first", () => {
    const words = refusalWords("PHYSICAL_COUNT_DELIVERY_REVERSED")!;
    expect(Object.values(words).join(" ")).not.toMatch(/zero|changed/);
    expect(words.notice).toMatch(/Other parts .* may have been recorded; reload before planning again\..* receive only bottles that stock doesn’t show\./);
    // The card shows the heading only when the notice does not already open with it.
    expect(words.notice.startsWith(words.title)).toBe(true);
  });
  it("never guesses about a code it does not know", () => {
    for (const code of ["PHYSICAL_UNAVAILABLE", "toString", ""]) expect(refusalKind(code)).toBeNull();
  });
});
