import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authErrorMessage } from "@/lib/auth/redirects";
import { isPilotVisibilityCheck } from "./navigation-events";
import { confirmAccount } from "./page-account";
import { readFetch } from "./read-fetch";
import { isSigningOut, isSigningOutHere, signOutOfPilot } from "./sign-out";

let steps: string[];
const changed = (event: Event) => { steps.push(isPilotVisibilityCheck(event) ? "recheck" : "announce"); };
beforeEach(() => {
  window.dispatchEvent(new Event("terroir:session-changed"));
  confirmAccount("a1");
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
    expect(steps).toEqual(["ask:sign-out", "DELETE:/api/pilot/session?account=a1", "announce", "go:/login"]);
  });

  it("names the wider scope only when it is asked for", async () => {
    answer(status(204));
    await signOutOfPilot("every-device");
    expect(steps[0]).toBe("DELETE:/api/pilot/session?scope=everywhere&account=a1");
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
      expect(steps).toEqual(["DELETE:/api/pilot/session?account=a1"]);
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
  const HERE = "DELETE:/api/pilot/session?account=a1";
  const EVERYWHERE = "DELETE:/api/pilot/session?scope=everywhere&account=a1";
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
      confirmAccount("a1"); steps = []; const reply = held();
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
    expect(steps).toEqual([EVERYWHERE, "announce", "recheck"]);
  });
});

describe("only the person on screen", () => {
  const signedInAsSomeoneElse = () => { window.dispatchEvent(new Event("terroir:session-changed")); confirmAccount("b2"); };

  it("leaves this device without naming an account when none is known, but never every device", async () => {
    window.dispatchEvent(new Event("terroir:session-changed")); steps = [];
    const fetch = answer(status(204));
    expect(await signOutOfPilot("every-device")).toMatchObject({ kind: "failed", message: expect.stringContaining("can't tell which account") });
    expect(fetch).not.toHaveBeenCalled();
    expect(await signOutOfPilot()).toEqual({ kind: "signed-out" });
    expect(steps).toEqual(["DELETE:/api/pilot/session", "announce", "go:/login"]);
  });

  it("says someone else is here when the server refuses, tells no other tab and asks who it is", async () => {
    for (const scope of ["this-device", "every-device"] as const) {
      steps = []; answer(status(409));
      expect(await signOutOfPilot(scope)).toMatchObject({ kind: "failed", someoneElse: true, message: expect.stringContaining("nothing was signed out") });
      expect(steps.slice(1)).toEqual(["recheck"]);
    }
  });

  it("neither announces nor leaves the page when the session changed while the request ran", async () => {
    for (const scope of ["this-device", "every-device"] as const) {
      confirmAccount("a1"); steps = [];
      let reply!: (response: Response) => void;
      answer(() => new Promise<Response>((resolve) => { reply = resolve; }));
      const result = signOutOfPilot(scope);
      signedInAsSomeoneElse();
      reply(new Response(null, { status: 204 }));
      expect(await result).toMatchObject({ kind: "failed" });
      expect(steps.slice(1)).toEqual(["announce", "recheck"]);
      window.dispatchEvent(new Event("terroir:session-changed"));
    }
  });

  it("has every tab ask again after an answer that came too late, since it may have removed the sign-in they share", async () => {
    const told: string[] = [];
    vi.stubGlobal("BroadcastChannel", class { postMessage(message: { type: string }) { told.push(message.type); } close() {} });
    let reply!: (response: Response) => void;
    answer(() => new Promise<Response>((resolve) => { reply = resolve; }));
    const result = signOutOfPilot();
    signedInAsSomeoneElse();
    reply(new Response(null, { status: 204 })); await result;
    expect(told).toEqual(["account-recheck"]);
  });

  it("gives the next person's own press its own request at once, however long the earlier one hangs", async () => {
    const replies: ((response: Response) => void)[] = [];
    answer(() => new Promise<Response>((resolve) => { replies.push(resolve); }));
    const earlier = signOutOfPilot();
    expect(isSigningOutHere()).toBe(true);
    signedInAsSomeoneElse();
    // Theirs to press, though the earlier person's request is still out.
    expect(isSigningOutHere()).toBe(false); expect(isSigningOut()).toBe(true);
    const own = signOutOfPilot();
    expect(own).not.toBe(earlier); expect(isSigningOutHere()).toBe(true);
    expect(steps.at(-1)).toBe("DELETE:/api/pilot/session?account=b2");
    replies[1](new Response(null, { status: 204 }));
    expect(await own).toEqual({ kind: "signed-out" });
    expect(steps.slice(-2)).toEqual(["announce", "go:/login"]);
    replies[0](new Response(null, { status: 204 }));
    expect(await earlier).toMatchObject({ kind: "failed" });
    expect(steps.at(-1)).toBe("recheck"); expect(isSigningOut()).toBe(false);
  });
});

describe("reads of the person who is leaving", () => {
  /** The sign-out answers when told to. A read fails when it is stopped. */
  function network() {
    let reply!: (code: number) => void;
    const reads: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
      if (init.method === "DELETE") { reply = (code) => resolve(new Response(null, { status: code })); return; }
      reads.push(init.signal!); init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
    })));
    return { reads, reply: (code: number) => reply(code) };
  }
  let page: AbortController;
  beforeEach(() => { page = new AbortController(); });
  afterEach(() => page.abort());
  const read = () => { void readFetch("/api/pilot/account", { signal: page.signal }).catch(() => {}); return new Promise((settled) => setTimeout(settled)); };

  it("stops them before the request goes out, so none can bring a renewed sign-in back, and sends them again if it fails", async () => {
    const { reads, reply } = network();
    await read(); expect(reads).toHaveLength(1);
    const leaving = signOutOfPilot();
    expect(reads[0].aborted).toBe(true);
    await read(); expect(reads).toHaveLength(1);
    reply(503); expect(await leaving).toMatchObject({ kind: "failed" });
    await vi.waitFor(() => expect(reads).toHaveLength(3));
  });

  it("holds nothing back when an open screen refuses, or for the next person while an earlier sign-out hangs", async () => {
    const { reads, reply } = network();
    await read();
    const refuse = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", refuse);
    try { await signOutOfPilot(); } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
    expect(reads[0].aborted).toBe(false);
    const leaving = signOutOfPilot();
    window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
    await read(); expect(reads).toHaveLength(1);
    window.dispatchEvent(new Event("terroir:session-changed"));
    // The stopped one, the held one and this one.
    await read(); expect(reads).toHaveLength(4);
    reply(204); await leaving;
  });
});
