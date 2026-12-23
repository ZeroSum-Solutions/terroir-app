import { afterEach, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { createServiceCommand } from "@/domains/custody/physical-command";
import { PHYSICAL_ERRORS, PhysicalLedgerError } from "./physical-ledger";
import { physicalPost } from "./physical-api";

const { commit } = vi.hoisted(() => ({ commit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure: vi.fn() }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<typeof import("@/lib/pilot/scope-context")>(),
  resolvePilotScope: vi.fn(async () => ({ kind: "resolved", actorId: scope.actorId, actorUserId: id(90), context: { businessId: scope.tenantId, venueId: scope.venueId } })) }));
vi.mock("./physical-ledger", async (original) => ({ ...await original<typeof import("./physical-ledger")>(), commitPhysicalRequest: commit }));
afterEach(() => commit.mockReset());

const command = createServiceCommand(bottle, scope, { operationKey: id(70), kind: "pour", amountMl: 1 });
const OTHER: Partial<Record<(typeof PHYSICAL_ERRORS)[number], number>> = { PHYSICAL_COMMAND_INVALID: 400, PHYSICAL_PERMISSION_DENIED: 403 };
/** A refusal sent as 503 leaves the entry "uncertain", so every code the ledger names must answer here. */
it.each(PHYSICAL_ERRORS.map((code) => [code, OTHER[code] ?? 409] as const))("answers %s with %i", async (code, status) => {
  commit.mockRejectedValue(new PhysicalLedgerError(code));
  const response = await physicalPost(new Request("http://localhost/api/pilot/service", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, actorUserId: id(90), scope, operationKey: id(70), action: "service", command }) }), ["service"]);
  expect(response.status).toBe(status);
});
