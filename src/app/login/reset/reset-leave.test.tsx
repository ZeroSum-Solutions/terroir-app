import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResetView } from "./reset-view";

const API = "/api/pilot/session/recovery";
let root: Root;
let container: HTMLElement;
let fetch: ReturnType<typeof vi.fn>;
let leave: ReturnType<typeof vi.spyOn>;
let reload: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  leave = vi.spyOn(window.location, "replace").mockImplementation(() => {});
  reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  window.history.replaceState(null, "", "/login/reset");
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A refreshed page whose reset has this long left. */
async function reopen(secondsLeft = 200) {
  fetch.mockResolvedValueOnce(Response.json({ ready: true, email: "guest@example.test", secondsLeft }));
  await act(async () => root.render(<ResetView />));
  fetch.mockClear();
}
/** The page an emailed link opens, before Continue is pressed. */
async function atContinue() {
  window.history.replaceState(null, "", "/login/reset#token_hash=synthetic_hash_0123456789");
  await act(async () => root.render(<ResetView />));
}
async function submit(answer?: Response) {
  if (answer) fetch.mockResolvedValueOnce(answer);
  await act(async () => { container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
function typePassword() {
  for (const input of container.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "synthetic-new-password";
}
const button = (label: string) => [...container.querySelectorAll("button")].find((one) => one.textContent === label);
const pageEvent = (type: string, persisted: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event(type), { persisted })); });
const heading = () => container.querySelector("h1")!.textContent;
const alert = () => container.querySelector('[role="alert"]')?.textContent;
const back = () => [...container.querySelectorAll("button")].find((one) => one.textContent === "Back to sign in")!;
const press = () => act(async () => back().click());
const pass = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
const ENDS = [API, expect.objectContaining({ method: "DELETE", credentials: "same-origin" })];

describe("leaving a reset without a new password", () => {
  it("says how long the form stays open", async () => {
    await reopen();
    expect(container.textContent).toContain("Finish within 5 minutes");
  });

  it("ends it first, then replaces the page, so Back does not return to the form", async () => {
    let answer = (_response: Response) => {};
    await reopen();
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await press();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(...ENDS);
    expect(leave).not.toHaveBeenCalled();
    await act(async () => answer(Response.json({ closed: true })));
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
    expect(back().disabled).toBe(true);
    await press();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not pretend it ended when only this device let go of it", async () => {
    await reopen();
    fetch.mockResolvedValueOnce(Response.json({ code: "RESET_NOT_ENDED", message: "server words" }, { status: 503 }));
    await press();
    expect(leave).not.toHaveBeenCalled();
    expect(heading()).toBe("Reset closed on this device");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(container.textContent).toContain("couldn't confirm that it ended on our side");
    expect(container.textContent).toContain("within an hour");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector('a[href="/login"]')).not.toBeNull();
  });

  it.each<[string, () => Promise<Response>]>([
    ["no answer comes", async () => { throw new TypeError("offline"); }],
    ["something in between refuses it", async () => Response.json({ message: "Request not allowed." }, { status: 403 })],
    ["a gateway answers", async () => new Response("<html>", { status: 502 })],
    ["the answer is not a clear yes", async () => Response.json({})],
  ])("stays and says it may still be open when %s", async (_name, answer) => {
    await reopen();
    fetch.mockImplementationOnce(answer);
    await press();
    expect(leave).not.toHaveBeenCalled();
    expect(heading()).toBe("Choose a new password");
    expect(alert()).toMatch(/couldn't close this reset\. It may stay open on this device for up to 5 minutes/);
    fetch.mockResolvedValueOnce(Response.json({ closed: true }));
    await press();
    expect(leave).toHaveBeenCalledOnce();
  });
});

describe("a reset that is left open", () => {
  it("takes the form away when its time is up, and says why. The cookie runs out by itself", async () => {
    await reopen(60);
    await pass(59);
    expect(heading()).toBe("Choose a new password");
    await pass(2);
    expect(heading()).toBe("Time ran out");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector('a[href="/login/forgot"]')).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
  });

  it("forgets a link that was not used by then, and sends the person back to the email", async () => {
    await atContinue();
    await pass(299);
    expect(button("Continue")).toBeDefined();
    await pass(2);
    expect(heading()).toBe("Open the link in your email");
    expect(container.querySelector("form")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["time runs out", () => pass(201)],
    ["the person leaves and Auth does not confirm it", () => { fetch.mockResolvedValueOnce(Response.json({ code: "RESET_NOT_ENDED" }, { status: 503 })); return press(); }],
    ["a second try finds the reset over", () => { typePassword(); return submit(Response.json({ code: "LINK_INVALID" }, { status: 410 })); }],
    ["a second try finds the reset closed here", () => { typePassword(); return submit(Response.json({ code: "LINK_REQUIRED" }, { status: 403 })); }],
  ])("still says that a save without an answer may have gone through, when %s", async (_name, end) => {
    await reopen();
    typePassword();
    fetch.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await end();
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("Your last save may have gone through");
    expect(container.textContent).toContain("Other devices may still be signed in");
  });

  it("gives a link opened just now the whole time", async () => {
    await atContinue();
    await pass(200);
    await submit(Response.json({ ready: true, email: null }));
    await pass(299);
    expect(heading()).toBe("Choose a new password");
    await pass(2);
    expect(heading()).toBe("Time ran out");
  });

  it("lets a save that is under way finish first", async () => {
    let answer = (_response: Response) => {};
    await reopen(60);
    typePassword();
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await pass(63);
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => answer(Response.json({ changed: true, signedOut: false })));
    await pass(10);
    expect(heading()).toBe("Your password is changed");
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("a page that is left, and the browser brings back from its memory", () => {
  const UNAVAILABLE = () => Response.json({ code: "UNAVAILABLE" }, { status: 503 });
  it.each<[string, () => Promise<void>]>([
    ["at Continue", atContinue],
    ["after Continue got no answer", async () => { await atContinue(); await submit(UNAVAILABLE()); }],
    ["after too many tries", async () => { await atContinue(); await submit(Response.json({ code: "TOO_MANY" }, { status: 429 })); }],
    ["with the form open", async () => { await atContinue(); await submit(Response.json({ ready: true, email: null })); container.querySelector<HTMLInputElement>('[name="password"]')!.value = "typed-by-someone"; }],
    ["with a refreshed form open", () => reopen()],
  ])("shows nothing of what it had and loads again: left %s", async (_name, begin) => {
    await begin();
    fetch.mockClear();
    await pageEvent("pagehide", true);
    await pageEvent("pageshow", true);
    expect(reload).toHaveBeenCalledOnce();
    expect([container.querySelector("form"), button("Continue")]).toEqual([null, undefined]);
    expect(container.innerHTML).not.toContain("typed-by-someone");
    // Until the page has loaded again, nothing can start with what it knew.
    await pass(400);
    expect([container.querySelector("form"), fetch.mock.calls.length]).toEqual([null, 0]);
  });

  it("has forgotten the link once it is left, even before it is shown again", async () => {
    await atContinue();
    await pageEvent("pagehide", true);
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(heading()).toBe("Open the link in your email");
  });

  it("does not load twice when it opens as usual", async () => {
    await atContinue();
    await pageEvent("pageshow", false);
    expect(reload).not.toHaveBeenCalled();
    expect(button("Continue")).toBeDefined();
  });

  it("starts over for another link that is pasted into it", async () => {
    await atContinue();
    window.history.replaceState(null, "", "/login/reset#token_hash=another_hash_0123456789");
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
    // Not counted: happy-dom also sends late events of its own for replaceState, which a browser never does.
    expect(reload).toHaveBeenCalled();
    window.history.replaceState(null, "", "/login/reset#top");
    reload.mockClear();
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("leaving at Continue", () => {
  // The server may have opened the reset although its answer never arrived, or an earlier one may still be open here.
  it.each<[string, () => Promise<void>]>([
    ["before it is pressed", async () => {}],
    ["after its answer was lost", async () => { fetch.mockRejectedValueOnce(new TypeError("offline")); await submit(); expect(alert()).toBeDefined(); fetch.mockClear(); }],
  ])("forgets the link and ends whatever is open: %s", async (_name, first) => {
    await atContinue();
    await first();
    fetch.mockResolvedValueOnce(Response.json({ closed: true }));
    await press();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(...ENDS);
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("cannot be left while Continue waits for its answer", async () => {
    await atContinue();
    fetch.mockReturnValueOnce(new Promise(() => {}));
    await submit();
    expect(back().disabled).toBe(true);
    await press();
    expect(fetch).toHaveBeenCalledOnce();
    expect(leave).not.toHaveBeenCalled();
  });

  it("says so when it could not end it, and has forgotten the link all the same", async () => {
    await atContinue();
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await press();
    expect(leave).not.toHaveBeenCalled();
    expect(alert()).toContain("couldn't close this reset");
    fetch.mockClear();
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(heading()).toBe("Open the link in your email");
  });
});
