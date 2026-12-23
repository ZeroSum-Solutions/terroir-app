import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { openAt } from "./address.test-helper";
import { SetupClient } from "./setup-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", async () => (await import("./address.test-helper")).navigation);

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venues = (count: number) => Array.from({ length: count }, (_, n) => ({ venueId: id(100 + n), venueName: `Room ${n + 1}`, places: [], listedWines: 0 }));
const owning = (count: number) => ({ version: 1, actor: "active", owned: [{ businessId: id(1), businessName: "Synthetic Bistro", venues: venues(count) }], otherAccess: false, accountId: id(90) });
const nothing = { version: 1, actor: "none", owned: [], otherAccess: false, accountId: id(90) };

let status: () => Response;
let sent: () => Response | Promise<Response>;
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  openAt("/");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  sent = () => new Promise<Response>(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (
    init?.method === "POST" ? sent() : url === "/api/pilot/setup" ? status() : Response.json({ contexts: [] }))));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const settle = async () => { for (let turn = 0; turn < 3; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
async function open(first: unknown) {
  status = () => Response.json(first);
  await act(async () => root.render(<SetupClient />));
  await settle();
}
const comeBack = async () => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); };
const busy = () => Response.json({ message: "Setup is busy." }, { status: 503 });
const field = (label: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text));
const press = async (text: string) => { await act(async () => button(text)!.click()); await settle(); };
async function fill(label: string, value: string) {
  const element = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const mayLeave = () => requestWorkspaceNavigation("/pilot");

describe("leaving set up when its account check fails", () => {
  it.each([
    ["a new restaurant", nothing, ["Restaurant name", "First venue"]],
    ["a venue's new name and rooms", owning(1), ["Venue name", "Add rooms"]],
    ["another venue", owning(1), ["New venue name", "Its rooms"]],
    ["wines to read and one typed by hand", owning(1), ["Rows to read", "Producer"]],
  ])("lets someone clear %s and go", async (_what, first, labels) => {
    await open(first);
    const before = labels.map((label) => field(label).value);
    for (const label of labels) await fill(label, "Half typed");
    status = busy;
    await comeBack();
    expect(mayLeave()).toBe(false);
    await press("Clear what I typed");
    expect(mayLeave()).toBe(true);
    expect(sessionStorage.length).toBe(0);
    status = () => Response.json(first);
    await press("Try again");
    expect(labels.map((label) => field(label).value)).toEqual(before);
  });

  it("clears wines waiting for review too", async () => {
    await open(owning(1));
    await fill("Producer", "Example Estate");
    await fill("Wine", "Rouge");
    await press("Add to the review list");
    status = busy;
    await comeBack();
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
    await press("Clear what I typed");
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    expect(container.textContent).not.toContain("Example Estate");
    expect(sessionStorage.length).toBe(0);
  });

  it("still holds the page while wines are being saved, and lets go once they are", async () => {
    await open(owning(1));
    await fill("Rows to read", "Example Estate,Rouge,2020,750\n,No producer,2020,750");
    await press("Read these rows");
    let answer: (value: Response) => void = () => undefined;
    sent = () => new Promise<Response>((done) => { answer = done; });
    await press("Save 1 wine");
    status = busy;
    await comeBack();
    await press("Clear what I typed");
    expect(mayLeave()).toBe(false);
    expect([...Object.keys(sessionStorage)].filter((name) => name.includes(":keys:"))).toHaveLength(1);
    await act(async () => answer(Response.json({ message: "Busy." }, { status: 503 })));
    await settle();
    expect(mayLeave()).toBe(true);
  });

  it("does not bring cleared rows back when the save they came with succeeds", async () => {
    await open(owning(1));
    await fill("Rows to read", "Example Estate,Rouge,2020,750\n,No producer,2020,750");
    await press("Read these rows");
    let answer: (value: Response) => void = () => undefined;
    sent = () => new Promise<Response>((done) => { answer = done; });
    await press("Save 1 wine");
    status = busy;
    await comeBack();
    await press("Clear what I typed");
    status = () => Response.json(owning(1));
    await act(async () => answer(Response.json({ version: 1, kind: "add_wines", businessId: id(1), venueId: id(100), wines: [], added: 1, alreadyListed: 0, listedAgain: 0, replayed: false })));
    await settle();
    expect(mayLeave()).toBe(true);
    expect(sessionStorage.length).toBe(0);
  });
});

describe("the venue limit", () => {
  it("lets someone leave when another owner adds the last venue while they type one", async () => {
    await open(owning(19));
    await fill("New venue name", "Terrace");
    await fill("Its rooms", "Back store");
    expect(mayLeave()).toBe(false);
    status = () => Response.json(owning(20));
    await comeBack();
    expect(container.textContent).toContain("This restaurant has 20 venues, the most allowed here.");
    expect(mayLeave()).toBe(true);
  });

  it("still holds the page while the last venue is being added", async () => {
    await open(owning(19));
    await fill("New venue name", "Terrace");
    await press("Add this venue");
    status = () => Response.json(owning(20));
    await comeBack();
    expect(container.textContent).toContain("the most allowed here");
    expect(mayLeave()).toBe(false);
  });
});
