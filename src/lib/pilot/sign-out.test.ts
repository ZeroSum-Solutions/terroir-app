import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signOutOfPilot } from "./sign-out";

let steps: string[];
const changed = () => { steps.push("announce"); };
beforeEach(() => {
  steps = [];
  window.addEventListener("terroir:session-changed", changed);
  vi.spyOn(window.location, "assign").mockImplementation((url) => { steps.push(`go:${String(url)}`); });
});
afterEach(() => { window.removeEventListener("terroir:session-changed", changed); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function answer(respond: () => Promise<Response>) {
  const fetch = vi.fn((url: string, init: RequestInit) => { steps.push(`${init.method}:${url}`); return respond(); });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const status = (code: number) => async () => new Response(null, { status: code });

describe("the one way out", () => {
  it("asks open screens, ends the session, tells every screen, then loads the sign-in page", async () => {
    answer(status(204));
    const asked = (event: Event) => { steps.push(`ask:${(event as CustomEvent<{ destination: string }>).detail.destination}`); };
    window.addEventListener("terroir:workspace-navigation", asked);
    try { expect(await signOutOfPilot()).toEqual({ kind: "signed-out" }); } finally { window.removeEventListener("terroir:workspace-navigation", asked); }
    expect(steps).toEqual(["ask:sign-out", "DELETE:/api/pilot/session", "announce", "go:/login"]);
  });

  it("names the wider scope only when it is asked for", async () => {
    answer(status(204));
    await signOutOfPilot("every-device");
    expect(steps[0]).toBe("DELETE:/api/pilot/session?scope=everywhere");
  });

  it("sends nothing when an open screen refuses", async () => {
    const fetch = answer(status(204));
    const refuse = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", refuse);
    try {
      expect(await signOutOfPilot()).toMatchObject({ kind: "refused", message: expect.stringContaining("still signed in") });
    } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
    expect(fetch).not.toHaveBeenCalled(); expect(steps).toEqual([]);
  });

  it("says the person is still signed in for a failure, no answer, or a network page that answers 200", async () => {
    for (const respond of [status(503), status(403), status(401), async () => new Response("<html>Welcome to the wifi</html>"), async () => { throw new TypeError("offline"); }]) {
      steps = [];
      answer(respond);
      expect(await signOutOfPilot()).toMatchObject({ kind: "failed", message: expect.stringContaining("still signed in"), sessionEnded: false });
      expect(steps).toEqual(["DELETE:/api/pilot/session"]);
    }
  });

  it("does not claim the other devices are signed out when this sign-in had already ended", async () => {
    answer(status(401));
    expect(await signOutOfPilot("every-device")).toMatchObject({ kind: "failed", message: expect.stringContaining("weren't signed out"), sessionEnded: true });
    answer(status(503));
    expect(await signOutOfPilot("every-device")).toMatchObject({ kind: "failed", message: expect.stringContaining("couldn't confirm"), sessionEnded: false });
  });
});
