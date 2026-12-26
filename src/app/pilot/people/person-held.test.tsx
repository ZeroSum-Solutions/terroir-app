import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { PersonClient } from "./person-client";
import { as, backToTab, button, installPeopleServer, member, said, server, sessionChanged, visible } from "./people.test-helper";

/** The page of one person when it is not known, or no longer true, who reads it. The Report and Block sheets are the real ones. */
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const router = vi.hoisted(() => ({ replace: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../shell/person-panels", () => ({ PersonPanels: () => null }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const OVER = "Nobody is signed in here any more. If you just sent something from this page, it may not have been saved.";
const passOn = (reply: () => Promise<Response>) => reply();
const fault = async () => new Response("Bad gateway", { status: 502 });
const online = () => act(async () => { window.dispatchEvent(new Event("online")); });
const title = (page: Element) => page.querySelector("h1")!.textContent;
const asked = () => vi.mocked(fetch).mock.calls.map(([address]) => new URL(String(address), "http://local.test").searchParams.get("view"));
const report = (page: Element) => page.querySelector('button[aria-label^="Report"]')!;

/** Ada reads Bo's page. `go` changes the address in place, as a link from one person to another does. */
async function open(audience: "members" | "everyone" = "members", first?: null) {
  const ada = await member("ada", "Ada Example"), bo = await member("bo_example", "Bo Example", audience);
  server.account = ada.account;
  let go!: (id: string | null) => void;
  const page = await mount(createElement(function Address() {
    const [id, setId] = useState<string | null>(first === null ? null : bo.memberId);
    go = setId;
    return createElement(PersonClient, { id });
  }));
  vi.mocked(fetch).mockClear();
  return { ada, bo, page, go: (id: string | null) => act(async () => go(id)) };
}

it.each([["another person", undefined], ["a broken link", null]])("finds out that the sign-in ended when the address changes in place from %s", async (_, first) => {
  const { page, go } = await open("members", first);
  const cy = await member("cy_example", "Cy Example", "members");
  server.account = null;
  await go(cy.memberId);
  expect(asked()).toEqual(["person", "me", "person"]);
  expect([said(page)[0], [...page.querySelectorAll("a")].map((one) => one.textContent)]).toEqual([OVER, ["Sign in"]]);
});

it("says that something may not have been saved when the sign-in ends, and not to someone who was never signed in", async () => {
  const { ada, page } = await open("everyone");
  server.account = null;
  await backToTab();
  expect([title(page), said(page)]).toEqual(["Bo Example", [OVER]]);
  server.account = ada.account;
  await sessionChanged();
  expect([title(page), said(page)]).toEqual(["Bo Example", []]);
  await cleanup();
  server.account = null;
  const visitor = await mount(createElement(PersonClient, { id: ada.memberId }));
  expect(said(visitor).join()).not.toContain(OVER);
});

it("closes an open sheet when nobody can tell who is here, because it would block the way on, and keeps what was typed", async () => {
  const { page } = await open();
  await click(report(page));
  const note = () => page.querySelector("textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note(), "An invented note");
  await act(async () => { note()!.dispatchEvent(new Event("input", { bubbles: true })); });
  server.onRead = fault;
  await backToTab();
  expect([page.querySelector("dialog"), visible(page)]).toEqual([null, expect.stringContaining("Try again")]);
  server.onRead = passOn;
  await click(button(page, "Try again"));
  expect(title(page)).toBe("Bo Example");
  await click(report(page));
  expect(note()!.value).toBe("An invented note");
  // While the page only checks who is here, the sheet stays: that is over in a moment.
  await backToTab();
  expect(note()!.value).toBe("An invented note");
});

it("comes back by itself with the connection, for a member whose page is covered", async () => {
  const { page } = await open();
  server.onRead = fault;
  await backToTab();
  expect(visible(page)).not.toContain("Bo Example");
  server.onRead = passOn;
  await online();
  expect(visible(page)).toContain("Bo Example");
});

it("tells a visitor that the page could not be read again, and reads it when the connection is back", async () => {
  const { bo, page } = await open("everyone");
  server.account = null;
  await sessionChanged();
  await as(bo.account, { kind: "save_profile", expectedVersion: 2, displayName: "Bo Example", audience: "members" });
  server.onRead = fault;
  await backToTab();
  expect(said(page)).toEqual([OVER, expect.stringContaining("Try again")]);
  server.onRead = passOn;
  await online();
  expect(visible(page)).not.toContain("Bo Example");
});
