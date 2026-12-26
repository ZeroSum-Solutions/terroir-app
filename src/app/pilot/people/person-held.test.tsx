import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { Audience } from "@/domains/pilot/people/port";
import { FakeSafety } from "@/domains/pilot/safety/fake";
import type { SafetyRequest } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import { PersonClient } from "./person-client";
import { as, backToTab, button, installPeopleServer, later, member, refusal, said, server, sessionChanged, visible, yes, type Member } from "./people.test-helper";

/** The page of one person when it is not known, or no longer true, who reads it. The Report and Block sheets are the real ones. */
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const router = vi.hoisted(() => ({ replace: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
/** Another lane's part with something to report in it, for a test that turns it on. */
const parts = vi.hoisted(() => ({ on: false }));
async function withReview() {
  const { ReportButton } = await vi.importActual<typeof import("../safety/report-button")>("../safety/report-button");
  return function Reviews({ accountId }: { accountId: string | null }) {
    return parts.on ? createElement(ReportButton, { item: { kind: "wine_review", id: "5f0f3c1e-6a0b-4b7e-9a51-3f1f6f1f0a01" }, accountId }) : null;
  };
}
vi.mock("../shell/person-panels", async () => ({ PersonPanels: await withReview() }));
vi.mock("../inbox/person-panel", async () => ({ PersonPanel: await withReview() }));

installPeopleServer();
afterEach(async () => { parts.on = false; await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const NOTE = "An invented note";
const LOST = "What was sent from this page before that may not have been saved.";
const OVER = `Nobody is signed in here any more. ${LOST}`, CHANGED = `The account on this device changed. ${LOST}`;
const passOn = (reply: () => Promise<Response>) => reply();
const fault = async () => new Response("Bad gateway", { status: 502 });
const online = () => act(async () => { window.dispatchEvent(new Event("online")); });
const title = (page: Element) => page.querySelector("h1")!.textContent;
const asked = () => vi.mocked(fetch).mock.calls.map(([address]) => new URL(String(address), "http://local.test").searchParams.get("view"));
const report = (page: Element) => page.querySelector('button[aria-label^="Report"]')!;

/** Ada reads Bo's page. `go` changes the address in place, as a link from one person to another does. */
async function open(audience: "followers" | "members" | "everyone" = "members", first?: null) {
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

/** The Safety lane's own route, which answers from its fake once `answer` is let go. */
function safetyRoute(people: Member[], done?: () => unknown) {
  const safety = new FakeSafety(), answer = later(), others = vi.mocked(fetch).getMockImplementation()!;
  people.forEach(({ account, memberId }, at) => safety.join({ accountId: account, memberId, handle: `person_${at}`, displayName: `Person ${at}` }));
  vi.mocked(fetch).mockImplementation(async (address, init) => {
    if (address !== "/api/pilot/safety") return others(address, init);
    await answer.wait;
    const sent = await safety.as(server.account).run(JSON.parse(String(init!.body)) as SafetyRequest);
    if (sent.ok) await done?.();
    return sent.ok ? Response.json(sent.value) : Response.json({ code: sent.refusal }, { status: 409 });
  });
  return answer;
}
const sheet = (page: Element) => page.querySelector("dialog");
const closeSheet = (page: Element) => act(async () => { sheet(page)!.close(); await new Promise((resolve) => setTimeout(resolve, 0)); });
const write = (page: Element) => act(async () => {
  const note = page.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, NOTE);
  note.dispatchEvent(new Event("input", { bubbles: true }));
});
const inSheet = (page: Element, name: string) => [...sheet(page)!.querySelectorAll("button")].find((one) => one.textContent === name)!;

it("puts an open sheet aside when nobody can tell who is here, because it would block the way on, and brings it back as it was", async () => {
  const { page } = await open();
  await click(report(page));
  await write(page);
  // While the page only checks who is here, the sheet stays: that is over in a moment.
  const check = later();
  server.onRead = async (reply) => { await check.wait; return reply(); };
  await backToTab();
  expect([visible(page).includes("Checking your account"), sheet(page)!.open]).toEqual([true, true]);
  await check.release();
  server.onRead = fault;
  await backToTab();
  for (let press = 0; press < 2; press += 1) {
    expect([sheet(page)!.open, visible(page)]).toEqual([false, expect.stringContaining("Try again")]);
    await click(button(page, "Try again"));
  }
  server.onRead = passOn;
  const opens = vi.spyOn(HTMLDialogElement.prototype, "showModal");
  await click(button(page, "Try again"));
  expect([sheet(page)!.open, page.querySelector("textarea")!.value]).toEqual([true, NOTE]);
  // Once: from here on it is as open or as closed as its own part says.
  await backToTab();
  expect(opens).toHaveBeenCalledTimes(1);
  // The browser may close it by itself, and then its part is told again.
  await closeSheet(page);
  expect(sheet(page)).toBeNull();
});

it.each([
  ["Block or mute", "Block", "Blocking…", "You don’t see each other while you’re signed in."],
  ["Report", "Send report", "Sending…", "A moderator will look at it."],
])("leaves the way on free also while something is being sent, and then shows its answer: %s", async (opener, send, sending, words) => {
  const { ada, bo, page } = await open();
  const answer = safetyRoute([ada, bo]);
  await click([...page.querySelectorAll("button")].find((one) => one.textContent === opener)!);
  const reason = page.querySelector<HTMLInputElement>("dialog input[type=radio]");
  if (reason) await click(reason);
  await click(inSheet(page, send));
  expect(inSheet(page, sending).disabled).toBe(true);
  server.onRead = fault;
  await backToTab();
  expect(sheet(page)!.open).toBe(false);
  await answer.release();
  expect([sheet(page)!.open, visible(page)]).toEqual([false, expect.stringContaining("Try again")]);
  server.onRead = passOn;
  await click(button(page, "Try again"));
  expect([sheet(page)!.open, sheet(page)!.textContent]).toEqual([true, expect.stringContaining(words)]);
});

it("doesn't bring a sheet back to someone else, and tells them that what was sent may be lost", async () => {
  const { page } = await open();
  await click(report(page));
  server.onRead = fault;
  await backToTab();
  server.account = (await member("cy_example", "Cy Example")).account;
  server.onRead = passOn;
  const opens = vi.spyOn(HTMLDialogElement.prototype, "showModal");
  await click(button(page, "Try again"));
  expect([title(page), sheet(page), opens.mock.calls, said(page)]).toEqual(["Bo Example", null, [], [CHANGED]]);
  await backToTab();
  expect(said(page)).toHaveLength(1);
});

it("keeps a sheet also when the browser says only later that it closed, as in a tab that was hidden", async () => {
  const { page } = await open();
  await click(report(page));
  let tell!: () => void;
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.removeAttribute("open"); tell = () => this.dispatchEvent(new Event("close")); });
  server.onRead = fault;
  await backToTab();
  expect(sheet(page)!.open).toBe(false);
  const check = later();
  server.onRead = async (reply) => { await check.wait; return reply(); };
  await backToTab();
  await act(async () => tell());
  await check.release();
  expect(sheet(page)?.open).toBe(true);
  // From here on its own part is told again.
  await act(async () => { sheet(page)!.close(); tell(); });
  expect(sheet(page)).toBeNull();
});

it("shows that a block worked until the reader closes that, also when the page finds nobody any more", async () => {
  const { ada, bo, page } = await open();
  await safetyRoute([ada, bo], () => server.world.block(ada.account, bo.account)).release();
  await click(button(page, "Block or mute"));
  await click(inSheet(page, "Block"));
  for (let visit = 0; visit < 2; visit += 1) {
    await backToTab();
    expect([title(page), sheet(page)?.textContent]).toEqual(["Bo Example", expect.stringContaining("Blocked")]);
  }
  await closeSheet(page);
  expect(visible(page)).toContain("You blocked this person");
});

it("lets a report be read or finished when the person is gone meanwhile, and says so after it", async () => {
  const { bo, page } = await open();
  await click(report(page));
  await as(bo.account, { kind: "save_profile", expectedVersion: 2, displayName: "Bo Example", audience: "only_me" });
  await backToTab();
  expect([title(page), sheet(page)!.open]).toEqual(["Bo Example", true]);
  server.onRead = fault;
  await closeSheet(page);
  expect([title(page), visible(page).includes("Try again")]).toEqual(["Profile", true]);
  server.onRead = passOn;
  await online();
  expect(visible(page)).toContain("We can't find that person");
});

it.each(["failed", "is still under way"])("remembers that the person is gone while a sheet is open, also after a read that %s", async (how) => {
  const { bo, page } = await open(), answer = later();
  await click(report(page));
  await as(bo.account, { kind: "save_profile", expectedVersion: 2, displayName: "Bo Example", audience: "only_me" });
  await backToTab();
  // Who is here gets an answer, and the page of the person doesn't.
  server.onRead = (reply) => asked().at(-1) !== "person" ? reply() : how === "failed" ? fault() : answer.wait.then(fault);
  await backToTab();
  expect([title(page), sheet(page)!.open]).toEqual(["Bo Example", true]);
  await closeSheet(page);
  await answer.release();
  expect(visible(page)).not.toContain("Bo Example");
});

const LESS = "Only their followers see more here.";
/** Ada reports a review in another lane's part of Bo's page. `shows` changes what Bo shows and to whom. */
async function openReport(before: "followers" | "members" = "members") {
  parts.on = true;
  const { ada, bo, page } = await open(before);
  await click(page.querySelector('button[aria-label="Report this review"]')!);
  await write(page);
  const shows = (audience: Audience, displayName = "Bo Example") => as(bo.account, { kind: "save_profile", expectedVersion: before === "followers" ? 1 : 2, displayName, audience });
  return { ada, bo, page, shows, held: () => [title(page), sheet(page)?.open, page.querySelector("textarea")?.value, visible(page).includes(LESS)] };
}
it.each([["less", "members", "followers"], ["more", "followers", "members"]] as const)("keeps a report that is open in another lane's part when the reader may see %s meanwhile", async (_, before, after) => {
  const { page, shows, held } = await openReport(before);
  await shows(after, "Bo Renamed");
  for (let visit = 0; visit < 2; visit += 1) {
    await backToTab();
    // All of it is still the older page, so no words about following stand next to the parts of another answer.
    expect(held()).toEqual(["Bo Example", true, NOTE, before === "followers"]);
  }
  vi.mocked(fetch).mockClear();
  await click(inSheet(page, "Not now"));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect([held(), asked()]).toEqual([["Bo Renamed", undefined, undefined, after === "followers"], []]);
});

it("shows what is new under an open report when the reader may see as much as before, and drops a failure from before that", async () => {
  const { page, shows, held } = await openReport();
  server.onRead = (reply) => asked().at(-1) === "person" ? fault() : reply();
  await backToTab();
  expect([held(), visible(page).includes("Try again")]).toEqual([["Bo Example", true, NOTE, false], true]);
  server.onRead = passOn;
  await shows("everyone", "Bo Renamed");
  await backToTab();
  expect([held(), visible(page).includes("Try again")]).toEqual([["Bo Renamed", true, NOTE, false], false]);
});

it.each(["after a read that failed", "while a read is under way that then fails"])("shows less as soon as the sheet closes, %s", async (when) => {
  const { page, shows, held } = await openReport(), answer = later();
  await shows("followers");
  await backToTab();
  server.onRead = (reply) => asked().at(-1) !== "person" ? reply() : when.startsWith("after") ? fault() : answer.wait.then(fault);
  await backToTab();
  expect(held()).toEqual(["Bo Example", true, NOTE, false]);
  await closeSheet(page);
  expect(held()).toEqual(["Bo Example", undefined, undefined, true]);
  await answer.release();
  expect([held().at(-1), visible(page).includes("Try again")]).toEqual([true, true]);
});

it("ends the page at once when it is refused, also under an open sheet, and no failed read brings it back", async () => {
  const { ada, page, shows, held } = await openReport();
  await shows("followers");
  await backToTab();
  await server.world.outdate(ada.account, "age");
  vi.mocked(fetch).mockClear();
  await backToTab();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect([held(), asked()]).toEqual([["Profile", undefined, undefined, false], ["me", "person"]]);
  server.onRead = (reply) => asked().at(-1) === "person" ? fault() : reply();
  await click(button(page, "Try again"));
  expect([title(page), visible(page).includes("Try again")]).toEqual(["Profile", true]);
});

it.each(["followers", "only_me"] as const)("leaves a report that is still being sent where it is when the browser closes it by itself, and the page is for %s now", async (audience) => {
  const { ada, bo, page, shows } = await openReport(), answer = safetyRoute([ada, bo]);
  await click(page.querySelector("dialog input[type=radio]")!);
  await click(inSheet(page, "Send report"));
  await shows(audience);
  await backToTab();
  await closeSheet(page);
  expect([title(page), sheet(page)?.open]).toEqual(["Bo Example", true]);
  await answer.release();
  // The Safety lane's fake has no such review, so its answer is a problem. It has to be seen too.
  expect(sheet(page)!.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  await closeSheet(page);
  expect([sheet(page), title(page)]).toEqual([null, audience === "only_me" ? "Profile" : "Bo Example"]);
});

it("doesn't take over a page that was read as a visitor's when the next read of it fails", async () => {
  const { ada, bo, page } = await open("everyone");
  await as(bo.account, { kind: "follow", memberId: ada.memberId });
  await yes(ada, bo);
  await backToTab();
  let reads = 0;
  // The first one reaches the server as if nobody were signed in. The check that follows says that Ada is.
  server.onRead = async (reply) => {
    if (asked().at(-1) !== "person") return reply();
    if ((reads += 1) > 1) return fault();
    server.account = null;
    try { return await reply(); } finally { server.account = ada.account; }
  };
  await backToTab();
  expect([reads, title(page), visible(page).includes("Follows you"), visible(page).includes("Try again")]).toEqual([2, "Bo Example", true, true]);
});

it("keeps the page of a person who was gone and is back when a later read fails", async () => {
  const { bo, page } = await open();
  await as(bo.account, { kind: "save_profile", expectedVersion: 2, displayName: "Bo Example", audience: "only_me" });
  await backToTab();
  expect(visible(page)).toContain("We can't find that person");
  await as(bo.account, { kind: "save_profile", expectedVersion: 3, displayName: "Bo Example", audience: "members" });
  await backToTab();
  server.onRead = async (reply) => asked().at(-1) !== "person" ? reply() : fault();
  await backToTab();
  expect([title(page), visible(page).includes("Try again")]).toEqual(["Bo Example", true]);
});

it("remembers that the person is gone also while it asks who was told so", async () => {
  const { bo, page } = await open();
  const personFails = async (reply: () => Promise<Response>) => asked().at(-1) !== "person" ? reply() : fault();
  server.onRead = personFails;
  await backToTab();
  await as(bo.account, { kind: "save_profile", expectedVersion: 2, displayName: "Bo Example", audience: "only_me" });
  vi.mocked(fetch).mockClear();
  server.onRead = async (reply) => { if (asked().at(-1) === "person") server.onRead = personFails; return reply(); };
  await click(button(page, "Try again"));
  expect([asked(), title(page), visible(page).includes("Try again")]).toEqual([["person", "me", "person"], "Profile", true]);
});

it("says that something may be lost also when the account here is turned off now, and to the same person who comes back only what is true", async () => {
  const { page } = await open(), { account } = server;
  server.onRead = async (reply) => (await reply()) && refusal("SETUP_ACTOR_DISABLED");
  await sessionChanged();
  expect(said(page)[0]).toBe(`The account that is signed in here is turned off. ${LOST}`);
  server.onRead = passOn;
  await sessionChanged();
  expect(said(page)).toEqual([]);
  const cy = await member("cy_example", "Cy Example");
  for (const [who, line] of [[cy.account, [CHANGED]], [null, [OVER]], [cy.account, [CHANGED]]] as const) {
    server.account = who;
    await sessionChanged();
    if (who === null) expect(said(page)).toEqual(expect.arrayContaining([...line])); else expect(said(page)).toEqual(line);
  }
  expect(account).not.toBe(cy.account);
});

it("gives the browser a place in the page to put the focus back when the sheet closes", async () => {
  const { page } = await open();
  expect(document.activeElement).toBe(document.body);
  let from: Element | null = null;
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { from = document.activeElement; this.setAttribute("open", ""); });
  // A browser gives no focus to what is in a closed sheet, because that isn't drawn. jsdom does.
  const { focus } = HTMLElement.prototype;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) { if (!this.closest("dialog:not([open])")) focus.call(this, options); });
  const elsewhere = document.body.appendChild(document.createElement("button"));
  await click(report(page));
  for (const at of [null, "Try again", elsewhere]) {
    server.onRead = fault;
    await backToTab();
    act(() => { if (at === null) (document.activeElement as HTMLElement).blur(); else (typeof at === "string" ? button(page, at) : at).focus(); });
    server.onRead = passOn;
    await online();
    if (at === elsewhere) expect(from).toBe(elsewhere); else expect([from === document.body, page.contains(from)]).toEqual([false, true]);
  }
  elsewhere.remove();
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
