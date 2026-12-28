import { afterEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, type ProducerRequest } from "@/domains/pilot/producers/port";

import { readProducers, sendProducers, tidyWords } from "./producers-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const request: ProducerRequest = { version: 1, accountId: uuid(1), operationKey: uuid(2), command: { kind: "add_page", name: "Bodega Ejemplo", country: "ES" } };
const saved = { version: 1, operationKey: uuid(2), replayed: false, kind: "add_page", pageId: uuid(3), outcome: "done", claimId: null, pageVersion: null };
const answering = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
const send = async () => { const sent = await sendProducers(request); return sent.ok ? "saved" : sent.code; };
const read = () => readProducers({ view: "directory" }, new AbortController().signal);

describe("sending a command", () => {
  it("counts only an answer that proves this very request", async () => {
    answering(saved);
    expect(await sendProducers(request)).toEqual({ ok: true, value: saved });
    for (const wrong of [{ ...saved, operationKey: uuid(9) }, { ...saved, kind: "leave" }, { ...saved, extra: 1 }, {}]) {
      answering(wrong);
      expect(await send()).toBe("unknown");
    }
  });

  it("says that nobody knows after a lost answer, a time limit or a server fault", async () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
      answering({ message: "Bad gateway" }, status);
      expect(await send()).toBe("unknown");
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>")));
    expect(await send()).toBe("unknown");
    const limit = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("Too slow", "TimeoutError")));
    vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => { init.signal!.throwIfAborted(); return Response.json(saved); }));
    expect([await send(), limit.mock.calls]).toEqual(["unknown", [[20_000]]]);
  });

  it("takes every 401 for the end of the sign-in, with a code or without", async () => {
    for (const body of [{ message: "Sign in again to continue." }, null]) {
      answering(body, 401);
      const ended = { ok: false, code: "SETUP_AUTH_REQUIRED", words: PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message };
      expect([await sendProducers(request), await read()]).toEqual([ended, ended]);
    }
  });

  it("passes on the route's words for a refusal it knows, and nobody else's", async () => {
    answering({ code: "PRODUCER_STALE", message: PRODUCER_REFUSALS.PRODUCER_STALE.message }, 409);
    expect(await sendProducers(request)).toEqual({ ok: false, code: "PRODUCER_STALE", words: PRODUCER_REFUSALS.PRODUCER_STALE.message });
    for (const body of [{ code: "P0001", message: "<b>Internal</b>" }, { message: "Request not allowed." }]) {
      answering(body, 403);
      expect(await sendProducers(request)).toMatchObject({ code: "refused", words: expect.stringMatching(/^Terroir didn’t accept this, so nothing was saved\./) });
    }
  });
});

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

it("keeps lines and emoji, and drops what the port refuses", () => {
  expect(tidyWords("  One\r\nTwo\tthree\u0007 🍷 \n")).toBe("One\nTwo three 🍷");
  expect(tidyWords("cut 🍷".slice(0, -1))).toBe("cut");
  for (const empty of ["", "  \n\t ", "\u0000"]) expect(tidyWords(empty)).toBeNull();
});
