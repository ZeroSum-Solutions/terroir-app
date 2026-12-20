import { describe, expect, it } from "vitest";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createReadToolRegistry, ToolRefusal, type ToolPorts } from "@/domains/agents/tools";
import { BUSINESS, context, fakePorts, id, VENUE } from "@/domains/agents/tools/fixtures.test-helper";
import { createCatalogReadPort } from "./receiving-ports";

/**
 * The tool through the whole real catalog read port (the search RPC and the
 * whole-list keyset read) over a client that counts every request. A search
 * that times out refuses at once, as the whole-list read refuses when its page
 * times out: one wait, never a second read that would time out too.
 */

const viewRow = (n: number) => ({
  approval_id: id(800 + n), business_id: BUSINESS, venue_id: VENUE, package_id: id(200 + n), package_kind: "bottle",
  volume_ml: 750, release_id: id(250 + n), vintage_kind: "year", vintage_year: 2020, wine_id: id(100 + n),
  wine_name: n === 1 ? "Reserve" : "Blanc", producer_id: id(150 + n), producer_name: n === 1 ? "Synthetic Estate" : "Sample Cellars",
  country_code: "FR",
});
const VIEW = [viewRow(1), viewRow(2)];

type Answer = { data: unknown; error: unknown };

/** A client: the search RPC answers `rpc`; each view page answers `page` (default: the rows past the cursor, 1000 at most). */
function countingClient(rpc: Answer, page?: Answer) {
  const requests = { rpc: 0, view: 0 };
  const from = (view: string) => {
    if (view !== "pilot_v1_approved_catalog") throw new Error(`unexpected view ${view}`);
    let cursor = "";
    const builder = {
      select: () => builder,
      eq: () => builder,
      gt: (_column: string, value: string) => { cursor = value; return builder; },
      order: () => builder,
      range: async (): Promise<Answer> => {
        requests.view += 1;
        return page ?? { data: VIEW.filter((row) => row.approval_id > cursor), error: null };
      },
    };
    return builder;
  };
  const client = {
    rpc: async () => { requests.rpc += 1; return rpc; },
    from,
  } as unknown as ReceivingDb;
  return { client, requests };
}

const run = (ports: ToolPorts) => createReadToolRegistry(ports).run(context({ maxRows: 50 }), "catalog_search", { query: "synthetic reserve" });

function toolOver(client: ReceivingDb, withSearch = true): ToolPorts {
  const { ports } = fakePorts({});
  const real = createCatalogReadPort(client);
  return { ...ports, catalog: withSearch ? real : { ...real, searchCandidates: undefined } };
}

const failure = (code: string | undefined): Answer => ({ data: null, error: { code, message: "synthetic failure" } });

async function refusalOf(read: Promise<unknown>): Promise<ToolRefusal> {
  const error = await read.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ToolRefusal);
  return error as ToolRefusal;
}

describe("catalog_search through the real port: a search timeout refuses once", () => {
  it("a statement timeout from the search throws without any whole-list request", async () => {
    const { client, requests } = countingClient(failure("57014"));
    const refusal = await refusalOf(run(toolOver(client)));
    expect(requests).toEqual({ rpc: 1, view: 0 });
    expect(refusal.code).toBe("unavailable");
  });

  it("answers exactly as the whole-list read does when its first page times out", async () => {
    const search = countingClient(failure("57014"));
    const viaSearch = await refusalOf(run(toolOver(search.client)));
    const list = countingClient(failure("57014"), failure("57014"));
    const viaList = await refusalOf(run(toolOver(list.client, false)));
    expect(list.requests).toEqual({ rpc: 0, view: 1 });
    expect({ code: viaSearch.code, message: viaSearch.message }).toEqual({ code: viaList.code, message: viaList.message });
    expect((viaSearch.cause as Error).message).toBe((viaList.cause as Error).message);
  });

  it.each([
    ["a function the database does not have yet", "42883"],
    ["a function missing from the API schema cache", "PGRST202"],
  ])("%s still reads the whole list, and answers as it does", async (_, code) => {
    const { client, requests } = countingClient(failure(code));
    const viaSearch = await run(toolOver(client));
    // The rows page, then the empty page that ends the keyset read.
    expect(requests).toEqual({ rpc: 1, view: 2 });
    const listOnly = countingClient(failure("unused"));
    expect(viaSearch).toEqual(await run(toolOver(listOnly.client, false)));
    expect(viaSearch).toMatchObject({ data: { matched: 1 } });
  });

  it("a refusal of the caller's catalog access still refuses without a whole-list request", async () => {
    const { client, requests } = countingClient(failure("42501"));
    await refusalOf(run(toolOver(client)));
    expect(requests).toEqual({ rpc: 1, view: 0 });
  });
});
