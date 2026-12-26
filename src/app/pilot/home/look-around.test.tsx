import { readFileSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AGE_RULE } from "@/lib/pilot/age-contract";

const lanes = vi.hoisted(() => ({}) as Record<string, { path: string; label: string; ready: boolean }>);
vi.mock("../shell/lane-entries", () => ({ LANE_ENTRIES: lanes }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams("") }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const { PilotClient } = await import("../pilot-client");

const NAMES = ["bottles", "clubs", "feed", "inbox", "label", "learn", "market", "people", "producers", "safety", "storage", "story", "wines"];
const personal = { kind: "personal", tenantId: "00000000-0000-4000-8000-000000000003", tenantName: "Private cellar", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };
let root: Root, page: HTMLElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  page = document.createElement("div");
  document.body.append(page);
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** Opens the home page with these lanes turned on. */
async function open(ready: string[], answer = () => new Response(null, { status: 401 })) {
  for (const name of NAMES) lanes[name] = { path: `/pilot/${name}`, label: name, ready: ready.includes(name) };
  vi.stubGlobal("fetch", vi.fn(async () => answer()));
  await act(async () => root.render(<PilotClient />));
}
const links = () => [...page.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
const headings = () => [...page.querySelectorAll("h1, h2")].map((heading) => `${heading.tagName} ${heading.textContent}`);

it("is the sign-in form alone while no lane is on", async () => {
  await open([]);
  expect(headings()).toEqual(["H1 Sign in to Terroir"]);
  expect(links()).toEqual([]);
  expect(page.textContent).toContain("Use the email and password you were given.");
});

it("offers the places that need no account, below the form, and none that need one", async () => {
  await open(NAMES.filter((name) => name !== "people"));
  expect(headings()).toEqual(["H1 Sign in to Terroir", "H2 Look around without an account"]);
  expect(links()).toEqual([["Discover", "/pilot/wines"], ["Producers", "/pilot/producers"], ["Clubs", "/pilot/clubs"], ["Learn", "/pilot/learn"]]);
  expect(page.textContent).toContain(`These pages are for people ${AGE_RULE.minimumAge} or older.`);
});

it("offers joining once its lane is on, and sends staff to the account their restaurant gives them", async () => {
  await open(["people"]);
  expect(headings()).toEqual(["H1 Sign in to Terroir", "H2 New to Terroir?"]);
  expect(links()).toEqual([["Join Terroir", "/pilot/people/join"]]);
  expect(page.textContent).toContain(`Anyone who is ${AGE_RULE.minimumAge} or older can join and keep a cellar of their own. For work, use the account your restaurant gives you.`);
  expect(page.textContent).toContain("Use your email and password, or the ones you were given.");
});

it("shows neither to someone who is signed in", async () => {
  await open(NAMES, () => Response.json({ accountId: "00000000-0000-4000-8000-000000000001", contexts: [personal] }));
  expect(page.querySelector("h1")?.textContent).toBe("Private cellar");
  expect(page.textContent).not.toMatch(/New to Terroir|Look around/);
});

it("prints the age without loading the People port into the restaurant home", () => {
  const imports = (path: string) => [...readFileSync(path, "utf8").matchAll(/from "([^"]+)"/gu)].map(([, name]) => name);
  expect(imports("src/lib/pilot/age-contract.ts")).toEqual(["zod", "@/domains/pilot/people/age-rule"]);
  expect(imports("src/domains/pilot/people/age-rule.ts")).toEqual([]);
});
