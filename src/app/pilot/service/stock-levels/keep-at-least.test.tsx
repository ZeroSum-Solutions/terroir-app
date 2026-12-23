import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeepAtLeast } from "./keep-at-least";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(90), venue = { businessId: id(1), venueId: id(2) }, wine = { ...venue, packageId: id(3) };
const stored = (minPackages: number | null, levelVersion: number, extra: object = {}) => ({
  version: 1, ...venue, accountId: USER, canEdit: true, levels: [{ packageId: id(3), producerName: "Sample Estate", wineName: "Hill Red",
    vintageKind: "year", vintageYear: 2019, packageKind: "bottle", volumeMl: 750, minPackages, levelVersion }], ...extra });
const saved = (minPackages: number | null, levelVersion: number) => ({ version: 1, kind: "stock_level", ...wine, levelVersion, minPackages, outcome: "saved", replayed: false });

let root: Root;
let container: HTMLDivElement;
let reads: (() => Response)[];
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
const open = async () => { await act(async () => root.render(<KeepAtLeast actorUserId={USER} {...wine} />)); await settle(); };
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
  it("sends the same request key again after a lost answer", async () => {
    reads = [() => Response.json(stored(null, 0))];
    saves = [() => Promise.reject(new Error("offline")), () => Response.json(saved(6, 1))];
    await open(); await type("6"); await press("Save"); await press("Save");
    expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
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
