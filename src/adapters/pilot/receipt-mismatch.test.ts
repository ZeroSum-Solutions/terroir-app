import { describe, expect, it } from "vitest";
import { id, mappingReceipt, mappingRequest, v2Receipt, v2Request } from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import { importReceipt, importRequest } from "@/domains/pilot/pos/import.fixtures.test-helper";
import { createRequest, receipt as placeReceipt } from "@/domains/custody/venue-place.fixtures.test-helper";
import { assertion, receipt as assertionReceipt, scope as assertionScope } from "@/domains/pilot/advice/fixtures.test-helper";
import { observe, receipt as posReceipt } from "@/domains/pilot/pos/fixtures.test-helper";
import { safeCode } from "@/lib/observability/failure-codes";
import { safeErrorName } from "@/lib/observability/failure-report";
import { commitPosImport, commitPosImportV2 } from "./pos-import";
import { commitPos } from "./pos-ledger";
import { commitPosMapping } from "./pos-mappings";
import type { ReceivingDb } from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
import { commitVenuePlace } from "./venue-places";
import { commitWineAssertion } from "./wine-advice-assert";

const answering = (data: unknown, error: unknown = null) => ({ rpc: async () => ({ data, error }) }) as unknown as ReceivingDb;
const caught = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);

describe("a save whose receipt is for something else", () => {
  it.each([
    ["sales import", "pos_import_uncertain", async (error?: unknown) => { const request = await importRequest(); return commitPosImport(answering(error ? null : { ...importReceipt(request), venueId: id(99) }, error), request); }],
    ["sales import, second format", "pos_import_uncertain", async (error?: unknown) => { const request = await v2Request(); return commitPosImportV2(answering(error ? null : { ...v2Receipt(request), rows: [] }, error), request); }],
    ["sales mapping", "pos_mapping_uncertain", async (error?: unknown) => commitPosMapping(answering(error ? null : { ...mappingReceipt(), command: { ...mappingRequest.command, packageId: id(999) } }, error), mappingRequest)],
    ["place", "venue_places_uncertain", async (error?: unknown) => commitVenuePlace(answering(error ? null : { ...placeReceipt(), actorId: id(99) }, error), createRequest)],
    ["sales record", "pos_uncertain", async (error?: unknown) => commitPos(answering(error ? null : { ...posReceipt, actorId: observe.actorUserId }, error), observe)],
    ["wine fact", "assertion_uncertain", async (error?: unknown) => commitWineAssertion(answering(error ? null : { ...assertionReceipt, actorId: assertionScope.actorUserId }, error), assertion)],
  ])("is named for a %s, and stays apart from a database failure", async (_name, message, commit) => {
    const mismatch = await caught(commit());
    expect(mismatch).toBeInstanceOf(ReceiptMismatchError);
    expect(mismatch).toMatchObject({ name: "ReceiptMismatchError", code: "RECEIPT_MISMATCH", message });
    expect(safeCode((mismatch as ReceiptMismatchError).code)).toBe("RECEIPT_MISMATCH");
    expect(safeErrorName(mismatch)).toBe("ReceiptMismatchError");
    const failed = await caught(commit({ code: "57014" }));
    expect(failed).toMatchObject({ message });
    expect(failed).not.toBeInstanceOf(ReceiptMismatchError);
  });
});
