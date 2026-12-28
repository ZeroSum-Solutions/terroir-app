import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { AddWine } from "./add-wine";
import { ADA, backToTab, BEN, button, installWinesServer, NEW, row, server, sessionChanged, uuid, visible, Y2020 } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); });
async function open(account: string | null = ADA) {
  server.account = account;
  return mount(<AddWine words="clos exemple" />);
}
const input = (page: Element, name: string) => page.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const fill = (page: Element, values: Record<string, string | true>) => act(async () => {
  for (const [name, value] of Object.entries(values)) {
    if (value === true) input(page, name).checked = true; else input(page, name).value = value;
    input(page, name).dispatchEvent(new Event("input", { bubbles: true }));
  }
});
const submit = (page: Element) => act(async () => { page.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const NAMES = { producer: "Clos Exemple", name: "Cuvée Neuve" };
const added = (more: object = {}, notThese: string[] = []) =>
  ({ kind: "add_wine", wine: { producer: "Clos Exemple", name: "Cuvée Neuve", style: null, country: null, region: null, grapes: [], ...more }, vintage: null, notThese });

describe("adding a wine", () => {
  it("asks a visitor to sign in, and comes back to the same words", async () => {
    const page = await open(null);
    expect(page.querySelector("form")).toBeNull();
    expect([...page.querySelectorAll("a")].find((one) => one.textContent === "Sign in")!.getAttribute("href")).toBe(`/login?next=${encodeURIComponent("/pilot/wines?add=yes&words=clos+exemple")}`);
  });

  it("sends what the label says, leaves out what isn't known, and opens the new page", async () => {
    const page = await open();
    expect(visible(page)).toContain("You looked for “clos exemple”.");
    await fill(page, { producer: "  Clos   Exemple ", name: "Cuvée Neuve", year: "2020", style: "red", grapes: "Syrah, Grenache,", country: "France" });
    await submit(page);
    expect(server.sent).toEqual([{ ...added({ style: "red", country: "France", grapes: ["Syrah", "Grenache"] }), vintage: 2020 }]);
    expect(router.push).toHaveBeenCalledWith(`/pilot/wines?id=${NEW}&edition=${Y2020}`);
    expect(requestWorkspaceNavigation("/pilot/feed")).toBe(true);
  });

  it("says what is missing or wrong at its field, and sends nothing", async () => {
    const page = await open();
    await fill(page, { producer: "", name: "?!", year: "19", grapes: "Syrah, syrah" });
    await submit(page);
    const problem = (name: string) => page.querySelector(`#${CSS.escape(input(page, name).id)}-problem`)?.textContent;
    expect([problem("producer"), problem("name"), problem("year"), problem("grapes")]).toEqual([
      "Type the producer, as the label says it.", "These words can’t be saved. Type them again.", "Give a year between 1800 and 2200.",
      "Give each grape once, with commas between them, and at most 20.",
    ]);
    expect([document.activeElement, server.sent]).toEqual([input(page, "producer"), []]);
    await fill(page, { ...NAMES, grapes: "", year: "2019", nonVintage: true });
    await submit(page);
    expect(problem("year")).toBe("Give a year, or say that the label has none, but not both.");
    await fill(page, { year: "" });
    await submit(page);
    expect(server.sent).toEqual([{ ...added(), vintage: "non_vintage" }]);
  });

  it("shows the pages with the same names first, and adds the wine only when it is none of them", async () => {
    server.same = Array.from({ length: 11 }, (_, n) => row(n + 1, { name: "Cuvée Neuve" }));
    const page = await open();
    await fill(page, NAMES);
    await submit(page);
    expect(visible(page)).toContain("Is it one of these?");
    expect([page.querySelectorAll("li").length, page.querySelector("li a")!.getAttribute("href"), page.querySelector("form")!.hidden]).toEqual([10, `/pilot/wines?id=${uuid(1)}`, true]);
    expect(document.activeElement!.textContent).toBe("Is it one of these?");
    // Opening one of them is the way on, so nothing holds the page.
    expect(requestWorkspaceNavigation("/pilot/feed")).toBe(true);
    await click(button(page, "None of these, add mine"));
    expect(page.querySelectorAll("li")).toHaveLength(1);
    await click(button(page, "None of these, add mine"));
    const ids = server.same.map(({ wineId }) => wineId);
    expect(server.sent).toEqual([added(), added({}, ids.slice(0, 10)), added({}, ids)]);
    expect(new Set(server.keys).size).toBe(3);
    expect(router.push).toHaveBeenCalledWith(`/pilot/wines?id=${NEW}`);
  });

  it("gives the form back, as it was, to somebody who wants to change it", async () => {
    server.same = [row(1)];
    const page = await open();
    await fill(page, NAMES);
    await submit(page);
    await click(button(page, "Change what I typed"));
    expect([page.querySelector("form")!.hidden, input(page, "name").value, document.activeElement]).toEqual([false, "Cuvée Neuve", input(page, "producer")]);
  });

  it("sends the same thing under the same key after a lost answer, and holds the page until it is known", async () => {
    const page = await open();
    server.onSend = async (reply) => { reply(); throw new TypeError("Failed to fetch"); };
    await fill(page, NAMES);
    await submit(page);
    expect(input(page, "name").disabled).toBe(true);
    let left = true;
    await act(async () => { left = requestWorkspaceNavigation("/pilot/feed"); });
    expect(left).toBe(false);
    expect(visible(page)).toContain("We don’t know yet if this wine was added.");
    server.onSend = async (reply) => reply();
    await click(button(page, "Try again"));
    expect([server.sent, new Set(server.keys).size]).toEqual([[added(), added()], 1]);
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["SAFETY_NOT_OPEN", SAFETY_REFUSALS.SAFETY_NOT_OPEN.message, null], ["PEOPLE_NOT_JOINED", "Join first.", "/pilot/people/join"], ["PEOPLE_AGE_NEEDED", "Confirm your age.", "/pilot/people/me"],
  ])("says why it was refused after %s, keeps what was typed, and shows the way on", async (code, message, way) => {
    const page = await open();
    server.onSend = async () => Response.json({ code, message }, { status: 403 });
    await fill(page, NAMES);
    await submit(page);
    const alert = page.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain(message);
    if (way) expect(alert.parentElement!.querySelector("a")!.getAttribute("href")).toBe(way);
    expect([input(page, "name").value, input(page, "name").disabled]).toEqual(["Cuvée Neuve", false]);
  });

  it("keeps what was typed over a return to the tab, and gives somebody else an empty form", async () => {
    const page = await open();
    await fill(page, NAMES);
    await backToTab();
    expect(input(page, "name").value).toBe("Cuvée Neuve");
    server.account = BEN;
    await sessionChanged();
    expect(input(page, "name").value).toBe("");
  });

  it("can be emptied when nobody can say who is signed in", async () => {
    const page = await open();
    await fill(page, NAMES);
    server.onAccount = async () => new Response(null, { status: 503 });
    await backToTab();
    expect(visible(page)).toContain("We can’t tell who is signed in right now. Anything you typed is still here.");
    await click(button(page, "Clear what I typed"));
    expect(input(page, "name").value).toBe("");
  });
});
