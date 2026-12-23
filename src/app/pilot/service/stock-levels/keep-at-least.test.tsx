import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeepAtLeast } from "./keep-at-least";
import { SAVE_LIMIT_MS } from "./levels-api";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const USER = id(90), venue = { businessId: id(1), venueId: id(2) }, wine = { ...venue, packageId: id(3) };
const stored = (minPackages: number | null, levelVersion: number, extra: object = {}) => ({
  version: 1, ...venue, accountId: USER, canEdit: true, levels: [{ packageId: id(3), producerName: "Sample Estate", wineName: "Hill Red",
    vintageKind: "year", vintageYear: 2019, packageKind: "bottle", volumeMl: 750, minPackages, levelVersion }], ...extra });
const saved = (minPackages: number | null, levelVersion: number) => ({ version: 1, kind: "stock_level", ...wine, levelVersion, minPackages, outcome: "saved", replayed: false });

let root: Root;
let container: HTMLDivElement;
let reads: (() => Response | Promise<Response>)[];
let saves: (() => Response | Promise<Response>)[];
let sent: Record<string, unknown>[];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  reads = []; saves = []; sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return reads.shift()!();
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return saves.shift()!();
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async (other: Partial<typeof wine> = {}) => { await act(async () => root.render(<KeepAtLeast actorUserId={USER} {...wine} {...other} />)); await settle(); };
const input = () => container.querySelector("input")!;
const button = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === text);
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = async (text: string) => { await act(async () => button(text)!.click()); await settle(); };

describe("Keep at least", () => {
  it("saves only on a press, from the version on screen", async () => {
    reads = [() => Response.json(stored(null, 0))]; saves = [() => Response.json(saved(6, 1))];
    await open();
    expect(container.querySelector("label")!.textContent).toBe("Keep at least");
    expect(input().value).toBe(""); expect(input().className).toMatch(/min-h-1[12]/); expect(button("Save")!.className).toContain("min-h-11");
    expect(button("Save")!.disabled).toBe(true);
    await type("6");
    expect(sent).toEqual([]);
    await press("Save");
    expect(sent).toMatchObject([{ ...wine, expectedVersion: 0, minPackages: 6 }]);
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Saved: at least 6 sealed bottles.");
    expect(container.textContent).not.toContain(id(3));
  });
  it("clears the level when the field is saved empty", async () => {
    reads = [() => Response.json(stored(6, 1))]; saves = [() => Response.json(saved(null, 2))];
    await open(); await type(""); await press("Save");
    expect(sent).toMatchObject([{ expectedVersion: 1, minPackages: null }]);
    expect(container.textContent).toContain("Saved: no level.");
  });
  it("refuses a number that is not a level without sending it", async () => {
    reads = [() => Response.json(stored(6, 1))];
    await open(); await type("0"); await press("Save");
    expect(sent).toEqual([]); expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("whole number from 1 to 9,999");
  });
  it("keeps what was typed after someone else's change, and saves next from their version", async () => {
    reads = [() => Response.json(stored(6, 1)), () => Response.json(stored(12, 2))];
    saves = [() => Response.json({ code: "STOCK_LEVEL_STALE", message: "Someone changed this after you opened it. Nothing was saved." }, { status: 409 }), () => Response.json(saved(8, 3))];
    await open(); await type("8"); await press("Save");
    expect(input().value).toBe("8");
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Someone changed this after you opened it. Nothing was saved. It is now at least 12 sealed bottles.");
    await press("Save");
    expect(sent.map((body) => body.expectedVersion)).toEqual([1, 2]);
    expect(sent[0].requestKey).not.toBe(sent[1].requestKey);
  });
  it.each([
    ["no connection", () => Promise.reject(new Error("offline"))],
    ["a server that is down", () => Response.json({ message: "down" }, { status: 503 })],
    ["a gateway page", () => new Response("<html>", { status: 502 })],
    ["a request that took too long", () => Response.json({}, { status: 408 })],
    ["a session that ended", () => Response.json({ message: "Sign in" }, { status: 401 })],
    ["an answer it can't read", () => Response.json({ hello: 1 })],
    ["an answer about another venue", () => Response.json({ ...saved(6, 1), venueId: id(8) })],
    ["an answer about another business", () => Response.json({ ...saved(6, 1), businessId: id(8) })],
    ["an answer about another wine", () => Response.json({ ...saved(6, 1), packageId: id(8) })],
    ["an answer with another number", () => Response.json(saved(7, 1))],
    ["an answer with another version", () => Response.json(saved(6, 5))],
  ])("keeps the whole request after %s, and sends exactly that again", async (_name, answer) => {
    reads = [() => Response.json(stored(null, 0)), () => Response.json(stored(6, 1))];
    saves = [answer, () => Response.json({ ...saved(6, 1), replayed: true })];
    await open(); await type("6"); await press("Save");
    expect(container.textContent).toContain("We couldn’t confirm whether that was saved.");
    expect(container.textContent).not.toContain("Saved:");
    expect(input().disabled).toBe(true); expect(button("Save")).toBeUndefined();
    await press("Send it again");
    expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(sent[0].requestKey).toMatch(UUID);
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Saved: at least 6 sealed bottles.");
    expect(input().disabled).toBe(false);
    expect(sessionStorage).toHaveLength(0);
  });
  it.each([["in this tab", false], ["in memory when storage refuses it", true]])("finds an unanswered save %s when the wine is opened again", async (_name, broken) => {
    if (broken) vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    reads = [() => Response.json(stored(null, 0)), () => Response.json(stored(null, 0)), () => Response.json(stored(6, 1))];
    saves = [() => Promise.reject(new Error("offline")), () => Response.json({ ...saved(6, 1), replayed: true })];
    await open(); await type("6"); await press("Save");
    await act(async () => root.render(null));
    await open();
    expect(input().value).toBe("6"); expect(input().disabled).toBe(true);
    await press("Send it again");
    expect(sent[1]).toEqual(sent[0]);
    expect(container.textContent).toContain("Saved: at least 6 sealed bottles.");
  });
  it("keeps an unanswered save for its own venue", async () => {
    reads = [() => Response.json(stored(null, 0)), () => Response.json(stored(3, 1, { venueId: id(7) })), () => Response.json(stored(null, 0))];
    saves = [() => Promise.reject(new Error("offline"))];
    await open(); await type("6"); await press("Save");
    await open({ venueId: id(7) });
    expect(input().value).toBe("3"); expect(input().disabled).toBe(false);
    await open();
    expect(input().value).toBe("6"); expect(button("Send it again")).toBeDefined();
  });
  it("shows no late read or late save at another venue, and finds the save again back home", async () => {
    let read!: (response: Response) => void, answer!: (response: Response) => void;
    const other = () => Response.json(stored(3, 1, { venueId: id(7) }));
    reads = [() => Response.json(stored(null, 0)), () => new Promise<Response>((resolve) => { read = resolve; }), other, () => Response.json(stored(6, 1)), other, () => Response.json(stored(6, 1))];
    saves = [() => new Promise<Response>((resolve) => { answer = resolve; })];
    await open(); await type("6"); await act(async () => button("Save")!.click());
    // Away and back while the save is on its way: its request is still there, locked.
    await open({ venueId: id(7) });
    expect(container.querySelector("input")).toBeNull();
    await open({ venueId: id(8) });
    await act(async () => read(other())); await settle();
    expect(container.querySelector("input")).toBeNull();
    await open();
    expect(input().value).toBe("6"); expect(button("Send it again")).toBeDefined();
    await open({ venueId: id(7) });
    await act(async () => answer(Response.json(saved(6, 1)))); await settle();
    expect(input().value).toBe("3"); expect(container.textContent).not.toContain("Saved:");
    // Its answer arrived meanwhile, so nothing is left to send again.
    await open();
    expect(input().value).toBe("6"); expect(input().disabled).toBe(false); expect(button("Send it again")).toBeUndefined();
    expect(sent).toHaveLength(1);
  });
  it("frees the number after a look, and says whether it was saved", async () => {
    reads = [() => Response.json(stored(null, 0)), () => Response.json({}, { status: 503 }), () => Response.json(stored(null, 0))];
    saves = [() => Promise.reject(new Error("offline")), () => Response.json(saved(8, 1))];
    await open(); await type("6"); await press("Save"); await press("Check what is saved");
    expect(container.textContent).toContain("What is saved can’t be loaded right now."); expect(input().disabled).toBe(true);
    await press("Check what is saved");
    expect(container.textContent).toContain("Your number isn’t saved so far. It is still no level."); expect(input().value).toBe("6");
    await type("8"); await press("Save");
    expect(sent[1]).toMatchObject({ minPackages: 8, expectedVersion: 0 }); expect(sent[1].requestKey).not.toBe(sent[0].requestKey);
  });
  it("shows what is saved now when a repeated save was changed again since", async () => {
    reads = [() => Response.json(stored(null, 0)), () => Response.json(stored(12, 2))];
    saves = [() => Promise.reject(new Error("offline")), () => Response.json({ ...saved(6, 1), replayed: true })];
    await open(); await type("6"); await press("Save"); await press("Send it again");
    expect(input().value).toBe("12");
    expect(container.textContent).toContain("Your number was saved, and it was changed again after that. It is now at least 12 sealed bottles.");
  });
  it.each([
    ["a repeated save", () => Response.json({ ...saved(6, 1), replayed: true })],
    ["someone else's change", () => Response.json({ code: "STOCK_LEVEL_STALE", message: "Someone changed this." }, { status: 409 })],
  ])("asks for a look when the number after %s can't be loaded", async (_name, answer) => {
    reads = [() => Response.json(stored(null, 0)), () => Response.json({}, { status: 503 }), () => Response.json(stored(12, 2))];
    saves = [answer];
    await open(); await type("6"); await press("Save");
    expect(container.textContent).toContain("Check what is saved before you try again.");
    expect(button("Save")!.disabled).toBe(true);
    await press("Check what is saved");
    expect(container.textContent).toContain("Saved now: at least 12 sealed bottles.");
  });
  it("sends one save for two quick presses", async () => {
    reads = [() => Response.json(stored(null, 0))]; saves = [() => Response.json(saved(6, 1))];
    await open(); await type("6");
    await act(async () => { const form = container.querySelector("form")!; form.requestSubmit(); form.requestSubmit(); });
    await settle();
    expect(sent).toHaveLength(1);
  });
  it("stops waiting after the limit and calls the save unanswered", async () => {
    reads = [() => Response.json(stored(null, 0))]; saves = [() => new Promise<Response>(() => undefined)];
    await open(); await type("6");
    vi.useFakeTimers();
    try {
      await act(async () => button("Save")!.click());
      expect(button("Save")!.getAttribute("aria-busy")).toBe("true");
      await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_LIMIT_MS); });
    } finally { vi.useRealTimers(); }
    expect(button("Send it again")).toBeDefined();
  });
  it("shows a long number whole and refuses it", async () => {
    reads = [() => Response.json(stored(null, 0))];
    await open(); await type("123456789"); await press("Save");
    expect(input().value).toBe("123456789"); expect(sent).toEqual([]);
    expect(container.textContent).toContain("whole number from 1 to 9,999");
  });
  it("reads the number again on return, and keeps what was typed", async () => {
    const back = async () => { await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }))); await settle(); };
    reads = [() => Response.json(stored(6, 1)), () => Response.json(stored(8, 2)), () => Response.json(stored(9, 3))];
    await open(); await back();
    expect(input().value).toBe("8");
    await type("20"); await back();
    expect(input().value).toBe("20");
    expect(container.textContent).toContain("Someone changed this. It is now at least 9 sealed bottles. What you typed isn’t saved.");
  });
  it("shows no late answer after the session changed", async () => {
    let answer!: (response: Response) => void;
    reads = [() => Response.json(stored(null, 0)), () => Response.json(stored(4, 3))];
    saves = [() => new Promise<Response>((resolve) => { answer = resolve; })];
    await open(); await type("6"); await act(async () => button("Save")!.click());
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed"))); await settle();
    await act(async () => answer(Response.json(saved(6, 1)))); await settle();
    expect(container.textContent).not.toContain("Saved:");
  });
  it.each([["venue", { venueId: id(8) }], ["business", { businessId: id(8) }], ["wine", { levels: [{ ...stored(6, 1).levels[0], packageId: id(8) }] }]])(
    "shows no number from another %s", async (_name, other) => {
      reads = [() => Response.json(stored(6, 1, other))];
      await open();
      expect(container.querySelector("input")).toBeNull();
      expect(container.textContent).toContain("The number to keep can’t be loaded right now.");
    });
  it.each([
    ["someone who may not set it", () => Response.json(stored(6, 1, { canEdit: false }))],
    ["a wine that is not on the list", () => Response.json(stored(6, 1, { levels: [] }))],
    ["another account's answer", () => Response.json(stored(6, 1, { accountId: id(91) }))],
    ["a refused read", () => Response.json({ code: "STOCK_LEVEL_DENIED", message: "No." }, { status: 403 })],
    ["a server without this route", () => new Response("Not found", { status: 404 })],
  ])("shows nothing for %s", async (_name, answer) => {
    reads = [answer];
    await open();
    expect(container.textContent).toBe("");
  });
  it("says when it can't be loaded, and tries again on a press", async () => {
    reads = [() => Response.json({ message: "down" }, { status: 503 }), () => Response.json(stored(6, 1))];
    await open();
    expect(container.textContent).toContain("The number to keep can’t be loaded right now.");
    await press("Try again");
    expect(input().value).toBe("6");
  });
});
