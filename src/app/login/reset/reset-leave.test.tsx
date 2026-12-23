import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResetView } from "./reset-view";

const API = "/api/pilot/session/recovery";
let root: Root;
let container: HTMLElement;
let fetch: ReturnType<typeof vi.fn>;
let leave: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  leave = vi.spyOn(window.location, "replace").mockImplementation(() => {});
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
const open = (secondsLeft: number) => Response.json({ ready: true, email: null, secondsLeft });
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
  it("closes by itself just before its time is up, and says why", async () => {
    await reopen(60);
    await pass(54);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(open(5)).mockResolvedValueOnce(Response.json({ closed: true }));
    await pass(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(...ENDS);
    expect(heading()).toBe("Time ran out");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector('a[href="/login/forgot"]')).not.toBeNull();
    expect(leave).not.toHaveBeenCalled();
  });

  it("leaves a newer reset alone that was opened in another tab meanwhile", async () => {
    await reopen(60);
    fetch.mockResolvedValueOnce(open(240));
    await pass(56);
    expect(heading()).toBe("Time ran out");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).not.toHaveProperty("method");
  });

  it.each<[string, () => Promise<unknown>]>([
    ["time runs out", () => { fetch.mockResolvedValueOnce(open(5)).mockResolvedValueOnce(Response.json({ closed: true })); return pass(196); }],
    ["the person leaves and Auth does not confirm it", () => { fetch.mockResolvedValueOnce(Response.json({ code: "RESET_NOT_ENDED" }, { status: 503 })); return press(); }],
  ])("still says that a save without an answer may have gone through, when %s", async (_name, end) => {
    await reopen();
    for (const input of container.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "synthetic-new-password";
    fetch.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await end();
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("Your last save may have gone through");
    expect(container.textContent).toContain("Other devices may still be signed in");
  });

  it("takes the form away even when the server cannot be reached", async () => {
    await reopen(60);
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await pass(56);
    expect(heading()).toBe("Time ran out");
  });

  it("gives a link opened just now the whole time", async () => {
    window.history.replaceState(null, "", "/login/reset#token_hash=synthetic_hash_0123456789");
    await act(async () => root.render(<ResetView />));
    fetch.mockResolvedValueOnce(Response.json({ ready: true, email: null }));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await pass(290);
    expect(heading()).toBe("Choose a new password");
    fetch.mockResolvedValueOnce(open(5)).mockResolvedValueOnce(Response.json({ closed: true }));
    await pass(6);
    expect(heading()).toBe("Time ran out");
  });

  it("lets a save that is under way finish first", async () => {
    let answer = (_response: Response) => {};
    await reopen(60);
    for (const input of container.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "synthetic-new-password";
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await pass(58);
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => answer(Response.json({ changed: true, signedOut: false })));
    await pass(10);
    expect(heading()).toBe("Your password is changed");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each<[string, () => Promise<void>]>([
    ["a refreshed page", () => reopen()],
    ["a page that used its link", async () => {
      window.history.replaceState(null, "", "/login/reset#token_hash=synthetic_hash_0123456789");
      await act(async () => root.render(<ResetView />));
      fetch.mockResolvedValueOnce(Response.json({ ready: true, email: null }));
      await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    }],
  ])("asks again when the browser brings back %s from its memory, with nothing typed left in it", async (_name, begin) => {
    await begin();
    container.querySelector<HTMLInputElement>('[name="password"]')!.value = "typed-by-someone";
    fetch.mockResolvedValueOnce(Response.json({ ready: false, email: null, secondsLeft: 0 }));
    await act(async () => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
    expect(heading()).toBe("Open the link in your email");
    expect(container.innerHTML).not.toContain("typed-by-someone");
  });
});
