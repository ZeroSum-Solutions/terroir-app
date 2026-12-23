import { describe, expect, it } from "vitest";
import { actorUserId, id, mappingReceipt, mappingRequest, scope, v2Receipt, v2Request } from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import { importReceipt, importRequest } from "@/domains/pilot/pos/import.fixtures.test-helper";
import { createRequest, receipt as placeReceipt } from "@/domains/custody/venue-place.fixtures.test-helper";
import { safeCode } from "@/lib/observability/failure-codes";
import { commitPosImport, commitPosImportV2 } from "./pos-import";
import { commitPosMapping } from "./pos-mappings";
import type { ReceivingDb } from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
import { commitVenuePlace } from "./venue-places";

const answering = (data: unknown, error: unknown = null) => ({ rpc: async () => ({ data, error }) }) as unknown as ReceivingDb;
const caught = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);

describe("a save whose receipt is for something else", () => {
  it.each([
    ["sales import", "pos_import_uncertain", async (error?: unknown) => { const request = await importRequest(); return commitPosImport(answering(error ? null : { ...importReceipt(request), venueId: id(99) }, error), request); }],
    ["sales import, second format", "pos_import_uncertain", async (error?: unknown) => { const request = await v2Request(); return commitPosImportV2(answering(error ? null : { ...v2Receipt(request), rows: [] }, error), request); }],
    ["sales mapping", "pos_mapping_uncertain", async (error?: unknown) => commitPosMapping(answering(error ? null : { ...mappingReceipt(), command: { ...mappingRequest.command, packageId: id(999) } }, error), mappingRequest)],
    ["place", "venue_places_uncertain", async (error?: unknown) => commitVenuePlace(answering(error ? null : { ...placeReceipt(), actorId: id(99) }, error), createRequest)],
  ])("is named for a %s, and stays apart from a database failure", async (_name, message, commit) => {
    const mismatch = await caught(commit());
    expect(mismatch).toBeInstanceOf(ReceiptMismatchError);
    expect(mismatch).toMatchObject({ name: "ReceiptMismatchError", code: "RECEIPT_MISMATCH", message });
    expect(safeCode((mismatch as ReceiptMismatchError).code)).toBe("RECEIPT_MISMATCH");
    const failed = await caught(commit({ code: "57014" }));
    expect(failed).toMatchObject({ message });
    expect(failed).not.toBeInstanceOf(ReceiptMismatchError);
  });
});
