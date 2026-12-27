import { afterEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";

import { sendSafety, tidyNote } from "./safety-api";
import { ana, bo, member, uuid } from "./safety-test-helpers";

afterEach(() => vi.unstubAllGlobals());

const request = { version: 1 as const, accountId: bo, operationKey: uuid(50), command: { kind: "block" as const, memberId: member(ana) } };
const saved = { version: 1, operationKey: uuid(50), replayed: false, kind: "block", memberId: member(ana), outcome: "done" };
const answering = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
const codeOf = async () => {
  const sent = await sendSafety(request);
  return sent.ok ? "saved" : sent.code;
};

describe("sending a command", () => {
  it("counts only an answer that proves this very request", async () => {
    answering(saved);
    expect(await sendSafety(request)).toEqual({ ok: true, value: saved });
    for (const wrong of [{ ...saved, operationKey: uuid(51) }, { ...saved, memberId: member(bo) }, { ...saved, kind: "mute" }, { ...saved, extra: 1 }, {}]) {
      answering(wrong);
      expect(await codeOf()).toBe("unknown");
    }
  });

  it("says that nobody knows after a lost answer, a time limit or a server fault", async () => {
    for (const status of [408, 500, 502, 503, 504]) {
      answering({ message: "Bad gateway" }, status);
      expect(await codeOf()).toBe("unknown");
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("Too slow", "TimeoutError"); }));
    expect(await codeOf()).toBe("unknown");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    expect(await codeOf()).toBe("unknown");
  });

  it("uses this app's own words for a refusal, never the server's", async () => {
    answering({ code: "SAFETY_SLOW_DOWN", message: "<b>Internal</b>" }, 429);
    expect(await sendSafety(request)).toEqual({ ok: false, code: "SAFETY_SLOW_DOWN", words: SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message });
    answering({ code: "not_ready", message: "This part of Terroir is not ready yet." }, 503);
    expect(await sendSafety(request)).toMatchObject({ code: "not_ready", words: "This part of Terroir is not ready yet." });
    answering({ message: "Request not allowed." }, 403);
    expect(await sendSafety(request)).toMatchObject({ code: "refused", words: expect.stringContaining("nothing was saved") });
  });
});

describe("a note", () => {
  it("keeps lines and emoji, and drops what the port refuses", () => {
    expect(tidyNote("  One\r\nTwo\tthree\u0007 🍷 \n")).toBe("One\nTwo three 🍷");
    expect(tidyNote("cut 🍷".slice(0, -1))).toBe("cut");
    for (const empty of ["", "  \n\t ", "\u0000"]) expect(tidyNote(empty)).toBeNull();
  });
});
