import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authErrorMessage } from "@/lib/auth/redirects";
import { isSigningOut, signOutOfPilot } from "./sign-out";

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
      expect(await signOutOfPilot()).toMatchObject({ kind: "failed", message: expect.stringMatching(/you're still signed in|you may still be signed in/), sessionEnded: false });
      expect(steps).toEqual(["DELETE:/api/pilot/session"]);
    }
  });

  it("does not claim the other devices are signed out when this sign-in had already ended", async () => {
    answer(status(401));
    expect(await signOutOfPilot("every-device")).toMatchObject({ kind: "failed", message: expect.stringContaining("couldn't confirm that your other devices"), sessionEnded: true });
    answer(status(503));
    expect(await signOutOfPilot("every-device")).toMatchObject({ kind: "failed", message: expect.stringContaining("couldn't confirm"), sessionEnded: false });
  });

  it("claims neither outcome when no answer of the server's own arrives", async () => {
    for (const scope of ["this-device", "every-device"] as const) {
      answer(async () => { throw new TypeError("offline"); });
      const result = await signOutOfPilot(scope);
      expect(result).toMatchObject({ kind: "failed", message: expect.stringContaining("may still be signed in") });
      expect(result).not.toMatchObject({ message: expect.stringContaining("You're still") });
    }
  });
});

describe("one sign-out at a time", () => {
  const HERE = "DELETE:/api/pilot/session";
  const EVERYWHERE = "DELETE:/api/pilot/session?scope=everywhere";
  const WARNED = "go:/login?error=other_devices_unconfirmed";
  function held() {
    const answers: ((response: Response) => void)[] = [];
    answer(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
    return (index: number, code: number) => answers[index](new Response(null, { status: code }));
  }

  it("makes this device wait for every device, and sends nothing more once that worked", async () => {
    const reply = held();
    const wide = signOutOfPilot("every-device"); const here = signOutOfPilot(); const again = signOutOfPilot();
    expect(again).toBe(here); expect(isSigningOut()).toBe(true);
    await new Promise((done) => setTimeout(done));
    expect(steps).toEqual([EVERYWHERE]);
    reply(0, 204);
    expect(await Promise.all([wide, here])).toEqual([{ kind: "signed-out" }, { kind: "signed-out" }]);
    expect(steps).toEqual([EVERYWHERE, "announce", "go:/login"]); expect(isSigningOut()).toBe(false);
  });

  it("signs this device out after every device failed, and the sign-in page says the others are unconfirmed", async () => {
    for (const code of [503, 401]) {
      steps = []; const reply = held();
      const wide = signOutOfPilot("every-device"); const here = signOutOfPilot();
      reply(0, code);
      expect(await wide).toMatchObject({ kind: "failed" });
      await vi.waitFor(() => expect(steps).toEqual([EVERYWHERE, HERE]));
      reply(1, 204);
      expect(await here).toEqual({ kind: "signed-out" });
      expect(steps).toEqual([EVERYWHERE, HERE, "announce", WARNED]);
    }
    expect(authErrorMessage("other_devices_unconfirmed")).toContain("couldn't confirm that your other devices are");
  });

  it("never reports every device as signed out when this device went first", async () => {
    const reply = held();
    const here = signOutOfPilot(); const wide = signOutOfPilot("every-device");
    reply(0, 204);
    expect(await here).toEqual({ kind: "signed-out" });
    expect(await wide).toMatchObject({ kind: "failed", sessionEnded: true });
    expect(steps).toEqual([HERE, "announce", WARNED]);
  });

  it("does not sign out someone who signed in while the press was waiting", async () => {
    const reply = held();
    const wide = signOutOfPilot("every-device"); const here = signOutOfPilot();
    window.dispatchEvent(new Event("terroir:session-changed"));
    reply(0, 503);
    expect(await wide).toMatchObject({ kind: "failed" }); expect(await here).toMatchObject({ kind: "failed" });
    expect(steps).toEqual([EVERYWHERE, "announce"]);
  });
});
