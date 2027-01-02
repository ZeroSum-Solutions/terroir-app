import { afterEach, describe, expect, it, vi } from "vitest";

import { EVENTS_REFUSALS, type EventsCommand, type EventsRefusalCode } from "@/domains/pilot/clubs/port";

import { readClubs, sendClubs } from "./clubs-api";
import { bo, refusal, uuid } from "./clubs-test-helpers";

const answers = (response: () => Response) => { const sent = vi.fn(async (..._args: [string, RequestInit?]) => response()); vi.stubGlobal("fetch", sent); return sent; };
afterEach(() => { vi.unstubAllGlobals(); });

const eventId = uuid(70), codes = Object.keys(EVENTS_REFUSALS) as EventsRefusalCode[];
const send = (command: EventsCommand = { kind: "answer_event", eventId, coming: true }) => sendClubs({ version: 1, accountId: bo, operationKey: uuid(60), command });
const read = (accountId: string | null = bo) => readClubs({ view: "my_notes" }, accountId, new AbortController().signal);
const result = (of: string, seat = "going") => Response.json({ version: 1, operationKey: uuid(60), replayed: false, outcome: "done", eventId: of, kind: "answer_event", seat });

describe("a command about a tasting", () => {
  it("goes to the tastings' own route, and is done when the answer is about this tasting", async () => {
    const sent = answers(() => result(eventId));
    expect(await send()).toMatchObject({ ok: true, value: { eventId, seat: "going" } });
    expect(sent.mock.calls[0][0]).toBe("/api/pilot/clubs/events");
  });

  it.each([["another tasting", () => result(uuid(71))], ["somebody who got no seat", () => result(eventId, "none")], ["a club", () => Response.json({ version: 1, operationKey: uuid(60), replayed: false, outcome: "done", clubId: eventId, kind: "join_club", place: "member" })]])(
    "may have been saved after an answer about %s", async (_what, response) => {
      answers(response);
      expect(await send()).toMatchObject({ ok: false, code: "unknown" });
    });

  it.each(codes)("is refused with %s in the port's words", async (code) => {
    answers(() => refusal(code));
    expect(await send()).toMatchObject({ ok: false, code, words: EVENTS_REFUSALS[code].message });
  });
});

describe("a read of tastings", () => {
  it("aren't ready while there is no route for them", async () => {
    answers(() => new Response("<!DOCTYPE html>", { status: 404 }));
    for (const answer of [await read(), await send()]) expect(answer).toEqual({ ok: false, code: "not_ready", words: "This part of Terroir is not ready yet." });
  });

  it("asks the tastings' own route, and shows nothing that was made for somebody else", async () => {
    const mine = { version: 1, accountId: bo, view: "my_notes", body: { rows: [], next: null } }, sent = answers(() => Response.json(mine));
    expect(await read()).toEqual({ ok: true, value: { rows: [], next: null } });
    expect(sent.mock.calls[0][0]).toBe("/api/pilot/clubs/events?view=my_notes");
    expect(await read(uuid(1))).toMatchObject({ ok: false, code: "ACCOUNT_CHANGED" });
  });

  it("says nothing of what was saved", async () => {
    for (const code of codes) {
      answers(() => refusal(code));
      expect(JSON.stringify(await read())).not.toMatch(/was (saved|changed)/);
    }
  });
});
