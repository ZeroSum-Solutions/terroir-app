import { describe, expect, it } from "vitest";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createReadToolRegistry, ToolRefusal } from "@/domains/agents/tools";
import { QUERY_MAX } from "@/domains/agents/tools/catalog-query";
import { catalogEntry, context, fakePorts } from "@/domains/agents/tools/fixtures.test-helper";
import { createCatalogReadPort } from "./receiving-ports";

/**
 * The tool through the real catalog read port, over a client that answers the
 * search RPC as migration 0173 or PostgREST would. Where the search does not
 * exist yet, the answer is the whole-list answer; a refusal of access and a
 * statement timeout stay refusals.
 */

/** A client whose search RPC answers `answer` for these words; it reads no table. */
function clientAnswering(answer: (words: string[]) => { data: unknown; error: unknown }) {
  const calls: string[][] = [];
  const client = {
    rpc: async (_name: string, args: { p_words: string[] }) => { calls.push(args.p_words); return answer(args.p_words); },
    from() { throw new Error("the search reads no table"); },
  } as unknown as ReceivingDb;
  return { client, calls };
}

const rows = [
  catalogEntry(1, { producerName: "Synthetic Estate", wineName: "Reserve" }),
  catalogEntry(2, { producerName: "Sample Cellars", wineName: "Blanc" }),
];

async function answers(query: string, answer: (words: string[]) => { data: unknown; error: unknown }) {
  const { ports, calls: portCalls } = fakePorts({ catalog: rows });
  const { client, calls } = clientAnswering(answer);
  const catalog = { ...ports.catalog, searchCandidates: createCatalogReadPort(client).searchCandidates };
  const plain = await createReadToolRegistry(ports).run(context({ maxRows: 50 }), "catalog_search", { query });
  const listedBefore = portCalls.filter((call) => call.port === "catalogList").length;
  const viaSearch = createReadToolRegistry({ ...ports, catalog }).run(context({ maxRows: 50 }), "catalog_search", { query });
  const lists = () => portCalls.filter((call) => call.port === "catalogList").length - listedBefore;
  return { plain, viaSearch, searched: calls, lists };
}

describe("catalog_search through the real port: a search that does not exist yet reads the whole list", () => {
  it("a query that folds past the word limit is not sent to the database, and answers as the whole list does", async () => {
    // As the 0173 function: a word over its limit is refused (22023).
    const { plain, viaSearch, searched, lists } = await answers("\uFB03".repeat(QUERY_MAX), (words) =>
      words.some((word) => word.length > 2_001)
        ? { data: null, error: { code: "22023", message: "AGENT_CATALOG_SEARCH_INVALID" } }
        : { data: { approved: 2, more: false, rows: [] }, error: null });
    expect(await viaSearch).toEqual(plain);
    expect(searched).toEqual([]);
    expect(lists()).toBe(1);
  });

  it.each([
    ["a function the database does not have yet", "42883"],
    ["a function missing from the API schema cache", "PGRST202"],
  ])("%s answers as the whole list does", async (_, code) => {
    const { plain, viaSearch, searched, lists } = await answers("synthetic reserve", () =>
      ({ data: null, error: { code, message: "synthetic failure" } }));
    expect(await viaSearch).toEqual(plain);
    expect(searched).toEqual([["synthetic", "reserve"]]);
    expect(lists()).toBe(1);
  });

  it.each([
    ["a refusal of the caller's catalog access", "42501"],
    ["a statement timeout (the whole list would time out too)", "57014"],
    ["invalid input", "22023"],
    ["an error with no code", undefined],
  ])("%s stays a refusal and never reads the whole list", async (_, code) => {
    const { plain, viaSearch, lists } = await answers("synthetic reserve", () =>
      ({ data: null, error: { code, message: "synthetic failure" } }));
    expect(plain).toMatchObject({ data: { matched: 1 } });
    await expect(viaSearch).rejects.toBeInstanceOf(ToolRefusal);
    expect(lists()).toBe(0);
  });
});
