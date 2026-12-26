import { afterEach, describe, expect, it, vi } from "vitest";

import { readProducers } from "./producers-api";

afterEach(() => { vi.unstubAllGlobals(); });

const answering = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
const read = () => readProducers({ view: "directory" }, new AbortController().signal);

describe("reading", () => {
  it("shows no answer to another question, and no words that aren't the route's", async () => {
    answering({ version: 1, accountId: null, view: "directory", body: { rows: [], next: null } });
    expect(await read()).toEqual({ ok: true, accountId: null, value: { rows: [], next: null } });
    answering({ version: 1, accountId: null, view: "wines", body: { rows: [], next: null } });
    expect(await read()).toMatchObject({ code: "unknown" });
    answering({ code: "P0001", message: "<b>Internal</b>" }, 400);
    expect(await read()).toMatchObject({ code: "unknown", words: "We couldn’t load this. Check the connection, then try again." });
  });
});
