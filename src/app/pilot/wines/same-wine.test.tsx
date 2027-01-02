import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { WineClient } from "./wine-client";
import { ADA, button, entryRow, installWinesServer, later, pair, refusal, row, server, uuid, visible, WINE } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../shell/wine-panels", () => ({ WinePanels: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));

installWinesServer();
const clock = vi.spyOn(performance, "now");
beforeEach(() => {
  let now = 0;
  clock.mockImplementation(() => (now += 1000));
  server.rows = [row(1, { name: "Cuvée Modèle" }), row(8, { name: "Cuvée Modèle", region: null, years: null }), row(9, { name: "Cuvée Modèle Rouge" })];
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const OPEN = "This wine has another page too";
async function open(account: string | null = ADA) { server.account = account; return mount(<WineClient id={WINE} edition={null} />); }
async function find() { const page = await open(); await click(button(page, OPEN)); return page; }
const found = (page: Element) => [...page.querySelectorAll('ul[aria-label="Pages found"] > li')].map((li) => li.textContent);
const focus = () => document.activeElement!.textContent;
const choose = (page: Element, name = "Cuvée Modèle") => click(button(page, `This one: Clos Exemple, ${name}`));
async function search(page: Element, words: string) {
  const form = page.querySelector<HTMLFormElement>('form[role="search"]')!;
  await act(async () => { (form.elements.namedItem("text") as HTMLInputElement).value = words; form.requestSubmit(); });
}

describe("saying that a wine has another page", () => {
  it("is for somebody who is signed in", async () => {
    expect(button(await open(null), OPEN)).toBeUndefined();
  });

  it("looks for the same names at once, among the pages alone, and never offers the page itself", async () => {
    server.entries = [entryRow(5, { producer: "Clos Exemple", name: "Cuvée Modèle" })];
    const page = await find();
    expect(focus()).toBe("Find the other page");
    expect(server.reads.at(-1)).toEqual({ view: "find", text: "Clos Exemple Cuvée Modèle", from: "page" });
    expect(found(page)).toEqual(["Cuvée ModèleClos ExempleRed, FranceNo year given. Not checked yet.This one", expect.stringContaining("Cuvée Modèle Rouge")]);
  });

  it("looks for other words, and says when it finds no other page", async () => {
    server.rows = [...server.rows, row(7, { producer: "Casa Prueba", name: "Tinto" })];
    const page = await find();
    await search(page, "tinto");
    expect(found(page)).toEqual([expect.stringContaining("Casa Prueba")]);
    await search(page, "nothing like it");
    expect(visible(page)).toContain("No other page found.");
    server.rows = [row(6, { name: "Nothing like it" })];
    await search(page, "nothing like it");
    expect(found(page)).toHaveLength(1);
  });

  it("asks which page should stay, and says what that means", async () => {
    const page = await find();
    await choose(page);
    expect(focus()).toBe("Which page should stay?");
    expect(visible(page)).toMatch(/The page you are onCuvée ModèleClos ExempleRed, FranceVintages 2019 to 2020\. Not checked yet\..*The page you foundCuvée ModèleClos ExempleRed, FranceNo year given/u);
    expect(visible(page)).toContain("The other one goes, with its names. So keep the page with the better-known names.");
    await click(button(page, "Choose another page"));
    expect(found(page)).toHaveLength(2);
    await click(button(page, "Cancel"));
    expect([focus(), server.sent]).toEqual([OPEN, []]);
  });

  it.each([["The page you are on", uuid(8), WINE], ["The page you found", WINE, uuid(8)]])("suggests that the other page goes when this one is kept: %s", async (says, wineId, intoId) => {
    const page = await find();
    await choose(page);
    await click(button(page, `Keep this page: ${says}`));
    expect(server.sent).toEqual([{ kind: "suggest_merge", wineId, intoId }]);
    expect(focus()).toBe("Thank you. A moderator compares the two pages and decides.");
  });

  it("says that the pair waits already, and whose choice counts", async () => {
    const { goes, stays } = pair(1);
    server.pairs = [pair(1, { goes: { ...goes, wineId: WINE }, stays: { ...stays, wineId: uuid(8) } })];
    const page = await find();
    await choose(page);
    await click(button(page, "Keep this page: The page you are on"));
    expect(focus()).toBe("Somebody said this already, and a moderator will decide. Which page would stay is as they said it.");
  });

  it("says why when it is refused, and sends one press once", async () => {
    const page = await find(), gate = later();
    await choose(page);
    server.onSend = async (reply) => { await gate.wait; reply(); return refusal("WINES_MERGE_GONE"); };
    const keep = button(page, "Keep this page: The page you found");
    await click(keep);
    await click(keep);
    await gate.release();
    expect(server.sent).toHaveLength(1);
    expect(page.querySelector('section [role="alert"]')!.textContent).toBe((await refusal("WINES_MERGE_GONE").json()).message);
  });

  it("sends the same press under the same key after no answer", async () => {
    const page = await find();
    await choose(page);
    server.onSend = async (reply) => { reply(); throw new TypeError("No connection"); };
    await click(button(page, "Keep this page: The page you found"));
    expect(visible(page)).toContain("we don't know if this was saved");
    server.onSend = async (reply) => reply();
    await click(button(page, "Keep this page: The page you found"));
    expect([server.sent.length, new Set(server.keys).size]).toEqual([2, 1]);
  });
});
