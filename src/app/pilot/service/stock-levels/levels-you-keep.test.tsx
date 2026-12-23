import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LevelsYouKeep } from "./levels-you-keep";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(90), venue = { businessId: id(1), venueId: id(2) };
const level = (n: number, producerName: string, minPackages: number | null, levelVersion = 1) => ({ packageId: id(n), producerName, wineName: "Red",
  vintageKind: "year", vintageYear: 2019, packageKind: "bottle", volumeMl: 750, minPackages, levelVersion });
const view = (levels: object[], extra: object = {}) => ({ version: 1, ...venue, accountId: USER, canEdit: true, levels, ...extra });

let root: Root, container: HTMLDivElement;
let list: () => Response, one: () => Response, save: () => Response;
let asked: string[];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return save();
    asked.push(url);
    return url.includes("packageId=") ? one() : list();
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async () => { await act(async () => root.render(<LevelsYouKeep actorUserId={USER} {...venue} />)); await settle(); };
const button = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent!.startsWith(text))!;
const press = async (text: string) => { await act(async () => button(text).click()); await settle(); };
const rows = () => [...container.querySelectorAll("li")].map((row) => row.querySelector("p")!.textContent);

describe("Levels you keep", () => {
  it("lists every wine with a level by name, and opens its editor", async () => {
    list = () => Response.json(view([level(4, "Sample B", 12), level(3, "Sample A", 6)]));
    one = () => Response.json(view([level(3, "Sample A", 6)]));
    await render();
    expect(container.textContent).toContain("Levels you keep (2)");
    expect(rows()).toEqual(["Sample A · Red · 2019 · 750 ml", "Sample B · Red · 2019 · 750 ml"]);
    expect(container.textContent).toContain("Keep at least 6 sealed bottles");
    expect(container.textContent).not.toContain(id(3));
    expect(button("Change").className).toContain("min-h-11");
    await press("Change the level of Sample A");
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("6");
    expect(asked).toEqual([`/api/pilot/stock/levels?businessId=${id(1)}&venueId=${id(2)}`, `/api/pilot/stock/levels?businessId=${id(1)}&venueId=${id(2)}&packageId=${id(3)}`]);
    await press("Close");
    expect(container.querySelector("input")).toBeNull();
  });
  it("keeps a cleared wine on screen until it is closed", async () => {
    list = () => Response.json(view([level(3, "Sample A", 6)]));
    one = () => Response.json(view([level(3, "Sample A", 6)]));
    save = () => Response.json({ version: 1, kind: "stock_level", ...venue, packageId: id(3), levelVersion: 2, minPackages: null, outcome: "saved", replayed: false });
    await render(); await press("Change");
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    list = () => Response.json(view([]));
    await press("Save");
    expect(container.textContent).toContain("Levels you keep (0)");
    expect(container.textContent).toContain("Saved: no level.");
    await press("Close");
    expect(rows()).toEqual([]);
    expect(container.textContent).toContain("No wine has a level yet.");
  });
  it.each([["someone who may not set levels", () => Response.json(view([], { canEdit: false }))], ["a server without this route", () => new Response("", { status: 404 })]])(
    "shows nothing to %s", async (_name, answer) => {
      list = answer;
      await render();
      expect(container.textContent).toBe("");
    });
  it.each([[401, false], [403, false], [503, true]])("reads again on reconnect after a %s answer: %s", async (status, again) => {
    list = () => Response.json({ message: "No." }, { status });
    await render();
    expect(asked).toHaveLength(1);
    await act(async () => { window.dispatchEvent(new Event("online")); }); await settle();
    expect(asked).toHaveLength(again ? 2 : 1);
    expect(container.textContent === "").toBe(!again);
  });
  it("says when it can't be loaded, and keeps a list that was", async () => {
    list = () => Response.json({}, { status: 503 });
    await render();
    expect(container.textContent).toContain("The levels you keep can’t be loaded right now.");
    list = () => Response.json(view([level(3, "Sample A", 6)]));
    await press("Try again");
    expect(rows()).toHaveLength(1);
    list = () => Response.json({}, { status: 503 });
    await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }))); await settle();
    expect(rows()).toHaveLength(1);
  });
});
