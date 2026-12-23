import { expect, it, vi } from "vitest";

import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { readPilotOperation } from "./operation-lookup";
import type { ReceivingDb } from "./receiving-catalog";

const recorded = { version: 1, status: "recorded", kind: "receive", recordedAt: "2026-12-20T18:00:00.000001Z", payloadSha256: "ab".repeat(32) };
const nothing = { version: 1, status: "not_recorded_yet" };
const answering = (reply: { data: unknown; error: unknown }) => {
  const rpc = vi.fn().mockResolvedValue(reply);
  return { rpc, client: { rpc } as unknown as ReceivingDb };
};

it.each([recorded, nothing])("asks about one key at one venue and returns the answer: $status", async (data) => {
  const { rpc, client } = answering({ data, error: null });
  expect(await readPilotOperation(client, scope, id(10))).toEqual(data);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("pilot_read_operation", { p_business_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: id(10) });
});
it.each<[string, { data: unknown; error: unknown }]>([
  ["a database error", { data: null, error: { code: "57014", message: "private detail" } }],
  ["an error beside an answer", { data: nothing, error: { code: "57014", message: "private detail" } }],
  ["a database without the function", { data: null, error: { code: "PGRST202", message: "private detail" } }],
  ["an empty reply", { data: null, error: null }], ["an unknown status", { data: { version: 1, status: "missing" }, error: null }],
  ["a record without its digest", { data: { ...recorded, payloadSha256: null }, error: null }],
])("throws on %s and never answers", async (_name, reply) => {
  await expect(readPilotOperation(answering(reply).client, scope, id(10))).rejects.toThrow("operation_lookup_unavailable");
});
it("keeps the reason of a failed read", async () => {
  const error = { code: "57014", message: "private detail" };
  await expect(readPilotOperation(answering({ data: null, error }).client, scope, id(10))).rejects.toMatchObject({ cause: error });
  await expect(readPilotOperation(answering({ data: null, error: null }).client, scope, id(10))).rejects.toMatchObject({ cause: { name: "ZodError" } });
});
it("throws when the request itself fails", async () => {
  await expect(readPilotOperation({ rpc: vi.fn().mockRejectedValue(new Error("offline")) } as unknown as ReceivingDb, scope, id(10))).rejects.toThrow();
});
