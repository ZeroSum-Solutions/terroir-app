import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AGE_RULE, MEMBER_CONSENT, PAGE_LIMIT } from "@/domains/pilot/people/port";
import { cleanup } from "@/test/render";
import { everyList, names, noLists, open, passOn, press, rows } from "./people-page.test-helper";
import { as, backToTab, button, field, follow, installPeopleServer, later, leaveTab, member, said, server, type Member } from "./people.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
beforeEach(() => {
  // As in a browser: a part that is hidden, or is only shown with something in it, can't take the focus.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) {
    if (this.closest("[hidden]") || (this.className.includes("empty:hidden") && !this.hasChildNodes())) return;
    focus.call(this, options);
  });
});
/** What the browser does when it draws the page: a part that doesn't show any more loses the focus. */
const drawn = () => act(async () => {
  const at = document.activeElement as HTMLElement;
  if (at.closest("[hidden]") || (at.className.includes("empty:hidden") && !at.hasChildNodes())) at.blur();
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const focusOn = (part: Element) => act(async () => (part as HTMLElement).focus());
const pressed = async (page: Element, label: string) => { await focusOn(page.querySelector(`button[aria-label^="${label} ("]`) ?? button(page, label)); await press(page, label); };
/** What has the focus: a part of the page that only stands in for what went away, or a control. */
const here = () => ({ standsIn: document.activeElement?.getAttribute("tabindex") === "-1", text: document.activeElement?.textContent });

it("stays in the list when trying again brings an empty one", async () => {
  server.onRead = noLists;
  const { page } = await open();
  server.onRead = passOn;
  await pressed(page, "Try again");
  expect(here()).toEqual({ standsIn: true, text: "Nobody is waiting for your answer." });
});

it("goes to the first person when trying again brings the list", async () => {
  server.onRead = noLists;
  const { page } = await open(everyList);
  server.onRead = passOn;
  await pressed(page, "Try again");
  expect(document.activeElement).toBe(rows(page, "Requests")[0]);
});

it("stays in the list when the connection comes back by itself", async () => {
  server.onRead = noLists;
  const { page } = await open(everyList);
  await focusOn(button(page, "Try again"));
  server.onRead = passOn;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(here()).toEqual({ standsIn: true, text: expect.stringContaining("Cy Example") });
  expect(document.activeElement?.contains(rows(page, "Requests")[0])).toBe(true);
});

it("stays at the end of the list when earlier rows can't be read", async () => {
  const { page } = await open(async (ada) => { for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(await member(`guest_${index}`, `Guest ${index}`), ada); });
  server.onRead = noLists;
  await pressed(page, "Show earlier ones");
  expect(here()).toEqual({ standsIn: true, text: expect.stringMatching(/Try again$/u) });
  expect(document.activeElement?.contains(rows(page, "Requests")[0])).toBe(false);
});

it.each([["row", "Requests", "Say no to Cy Example"], ["question", "Followers", "Remove Bo Example"]])("stays in the list when the %s with the focus is gone on a return to the tab", async (_, list, label) => {
  const { ada, page, around } = await open(everyList);
  await press(page, list);
  await focusOn(page.querySelector(`button[aria-label^="${label}"]`)!);
  if (list === "Followers") await press(page, label);
  for (const one of Object.values(around) as Member[]) await as(one.account, { kind: "unfollow", memberId: ada.memberId });
  await backToTab();
  expect([names(page, list), here()]).toEqual([[], { standsIn: true, text: expect.stringMatching(/^Nobody/u) }]);
});

it.each(["answer", "refusal"])("stays in the lists when the %s with the focus goes, because it was read", async (what) => {
  const { ada, page } = await open(async (one) => { await everyList(one); if (what === "refusal") await server.world.outdate(one.account, "consent"); });
  await pressed(page, "Let them follow: Cy Example");
  expect(here()).toEqual({ standsIn: true, text: expect.stringMatching(what === "answer" ? /^You said yes/u : /^Agree/u) });
  await leaveTab();
  await as(ada.account, { kind: "set_consent", consent: { agreed: true, version: MEMBER_CONSENT.version } });
  await backToTab();
  await drawn();
  expect([said(page), here()]).toEqual([[], { standsIn: true, text: expect.stringMatching(/^Who follows whom/u) }]);
});

it("goes to the first earlier row also when the connection had to come back first", async () => {
  const { page } = await open(async (ada) => { for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(await member(`guest_${index}`, `Guest ${index}`), ada); });
  server.onRead = noLists;
  await pressed(page, "Show earlier ones");
  server.onRead = passOn;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await drawn();
  expect(document.activeElement).toBe(rows(page, "Requests")[PAGE_LIMIT]);
});

it("leaves someone alone who went on while the earlier rows were read", async () => {
  const { page } = await open(async (ada) => { for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(await member(`guest_${index}`, `Guest ${index}`), ada); });
  const read = later();
  server.onRead = async (reply) => { await read.wait; return reply(); };
  await pressed(page, "Show earlier ones");
  await focusOn(field(page, "handle"));
  await read.release();
  expect([rows(page, "Requests").length, document.activeElement]).toEqual([PAGE_LIMIT + 1, field(page, "handle")]);
});

it.each(["finder", "way to confirm the age"])("stays on the page when the %s with the focus is gone on a return to the tab", async (part) => {
  const { ada, page } = await open(async (one) => { if (part !== "finder") await server.world.outdate(one.account, "age"); });
  await focusOn(part === "finder" ? field(page, "handle") : page.querySelector('a[href="/pilot/people/me"]')!);
  if (part === "finder") await server.world.outdate(ada.account, "age");
  else await as(ada.account, { kind: "confirm_age", age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" } });
  await backToTab();
  expect([field(page, "handle") === null, here()]).toEqual([part === "finder", { standsIn: true, text: expect.stringContaining("Who follows whom") }]);
});

it.each(["profile", "sign-in"])("stays on the page when the %s is gone on a return to the tab", async (what) => {
  const { ada, page } = await open(everyList);
  await focusOn(button(page, "Followers"));
  if (what === "sign-in") server.account = null; else await as(ada.account, { kind: "delete_account", currentPassword: "an invented password" });
  await backToTab();
  expect([page.querySelector("ul"), here()]).toEqual([null, { standsIn: true, text: expect.stringMatching(/people/u) }]);
});

it("goes to an answer that came while the page was checked, once the page is back", async () => {
  const { page } = await open(everyList);
  const answer = later(), check = later();
  server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
  await pressed(page, "Let them follow: Cy Example");
  server.onRead = async (reply) => { await check.wait; return reply(); };
  await backToTab();
  await answer.release();
  await check.release();
  expect([said(page), here()]).toEqual([["You said yes to Cy Example (@cy_example)."], { standsIn: true, text: "You said yes to Cy Example (@cy_example)." }]);
});

it("is left alone where the person went meanwhile", async () => {
  const { ada, page, around } = await open(everyList);
  const answer = later();
  server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
  await pressed(page, "Let them follow: Cy Example");
  await focusOn(field(page, "handle"));
  await answer.release();
  expect(document.activeElement).toBe(field(page, "handle"));
  await press(page, "Followers");
  await focusOn(button(page, "Followers"));
  for (const one of Object.values(around)) await as(one.account, { kind: "unfollow", memberId: ada.memberId });
  await backToTab();
  expect([names(page, "Followers"), document.activeElement]).toEqual([[], button(page, "Followers")]);
  // Someone who left the row for an empty part of the page is not taken back to it.
  await follow(around.cy, ada);
  await press(page, "Requests");
  const no = page.querySelector<HTMLElement>('button[aria-label^="Say no"]')!;
  await focusOn(no);
  await act(async () => no.blur());
  await as(around.cy.account, { kind: "unfollow", memberId: ada.memberId });
  await backToTab();
  expect([names(page, "Requests"), document.activeElement]).toEqual([[], document.body]);
});
