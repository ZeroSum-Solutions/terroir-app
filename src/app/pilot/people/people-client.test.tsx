import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FIND_LIMIT, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup, mount } from "@/test/render";
import PeoplePage from "./page";
import { everyList, find, losesAnswers, names, noLists, offline, open, passOn, press, rows } from "./people-page.test-helper";
import {
  as, backToTab, field, follow, installPeopleServer, later, member, refusal, said, server, sessionChanged, visible, words, type Member,
} from "./people.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** What the route's shared reader answers when the sign-in has ended. */
const signInAgain = () => Response.json({ message: "Sign in again to continue." }, { status: 401 });

describe("finding someone", () => {
  it("finds a whole handle, and by its start only profiles that are open to members", async () => {
    const { page } = await open(async () => {
      await member("cellar_bo", "Bo Example", "members");
      await member("cellar_cy", "Cy Example", "everyone");
      await member("cellar_di", "Di Example");
    });
    await find(page, " @Cellar ");
    expect(names(page, "People found")).toEqual(["Bo Example", "Cy Example"]);
    expect(said(page)).toContain("2 people found.");
    await find(page, "cellar_di");
    expect(names(page, "People found")).toEqual(["Di Example"]);
    expect(rows(page, "People found")[0].querySelector("a")!.getAttribute("href")).toMatch(/^\/pilot\/people\?id=[0-9a-f-]{36}$/);
    await find(page, "ada");
    expect(names(page, "People found")).toEqual(["Ada Example (you)"]);
  });

  it("says the same when nobody has the handle and when that person can't be found", async () => {
    const { page } = await open(async () => { await member("cellar_di", "Di Example"); await member("hermit", "Eve Example", "only_me"); });
    const seen = new Set<string>();
    for (const handle of ["cellar_d", "hermit", "nobody_here"]) {
      await find(page, handle);
      seen.add(visible(page));
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain("We found nobody for that.");
  });

  it("asks for a handle that can exist, beside the field, and sends nothing", async () => {
    const { page } = await open(async () => { await member("bo_example", "Bo Example"); });
    await find(page, "bo_example");
    const before = vi.mocked(fetch).mock.calls.length;
    for (const handle of ["", "ad", "1ada", "a b c", "a".repeat(31)]) {
      await find(page, handle);
      expect(words(page, "handle"), handle).toContain("Type 3 to 30 characters");
      expect(document.activeElement).toBe(field(page, "handle"));
      expect(visible(page)).not.toContain("Bo Example");
    }
    expect(vi.mocked(fetch).mock.calls).toHaveLength(before);
  });

  it("needs a current age answer, which the lists do not", async () => {
    const { page } = await open(async (ada) => {
      await follow(await member("bo_example", "Bo Example"), ada);
      await server.world.outdate(ada.account, "age");
    });
    expect(field(page, "handle")).toBeNull();
    expect([...page.querySelectorAll("a")].find((link) => link.textContent === "Confirm it on Your profile")!.getAttribute("href")).toBe("/pilot/people/me");
    expect(names(page, "Requests")).toEqual(["Bo Example"]);
  });

  it("drops a name that can't be seen any more when the reader comes back to the tab", async () => {
    let bo!: Member;
    const { ada, page } = await open(async () => { bo = await member("bo_example", "Bo Example", "members"); });
    await find(page, "bo_example");
    expect(names(page, "People found")).toEqual(["Bo Example"]);
    await server.world.block(bo.account, ada.account);
    const link = rows(page, "People found")[0].querySelector("a")!;
    act(() => link.focus());
    await backToTab();
    expect(visible(page)).not.toContain("Bo Example");
    // The focus stays in this part of the page.
    expect([document.activeElement?.tagName, document.activeElement?.querySelector("h2")?.textContent]).toEqual(["SECTION", "Find someone"]);
  });

  it("shows only what was asked for last", async () => {
    const { page } = await open(async () => { await member("bo_example", "Bo Example"); await member("cy_example", "Cy Example"); });
    await find(page, "bo_example");
    const slow = later();
    server.onRead = async (reply) => { const answer = await reply(); await slow.wait; return answer; };
    await find(page, "bo_example_two");
    // The names from before go while the next search runs.
    expect([said(page), names(page, "People found")]).toEqual([["Looking…"], []]);
    const next = later();
    server.onRead = async (reply) => { await next.wait; return reply(); };
    await find(page, "cy_example");
    await slow.release();
    expect(said(page)).toEqual(["Looking…"]);
    await next.release();
    expect([said(page), names(page, "People found")]).toEqual([["1 person found."], ["Cy Example"]]);
  });

  it("says why it could not look, and lets that go with the next search", async () => {
    const { page } = await open(async () => { await member("bo_example", "Bo Example"); });
    await find(page, "bo_example");
    server.onRead = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await find(page, "bo_example");
    expect([said(page), names(page, "People found")]).toEqual([[PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message], []]);
    const slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    await find(page, "bo_example");
    expect(said(page)).toEqual(["Looking…"]);
    await slow.release();
    expect(names(page, "People found")).toEqual(["Bo Example"]);
  });

  it("finds out who is here when a search is refused for that", async () => {
    const { ada, page } = await open();
    await server.world.outdate(ada.account, "age");
    await find(page, "nobody_here");
    expect(visible(page)).toContain("Confirm your age first.");
  });

  it("finds out that nobody is signed in any more when it looks for someone", async () => {
    const { page } = await open();
    server.account = null;
    await find(page, "nobody_here");
    expect(visible(page)).toContain("You're signed out");
  });

  it("says that there may be more when it found as many as it shows", async () => {
    const { page } = await open(async () => { for (let index = 0; index < FIND_LIMIT; index += 1) await member(`cellar_${index}`, `Guest ${index}`, "members"); });
    await find(page, "cellar");
    expect(visible(page)).toContain(`These are the first ${FIND_LIMIT}. Type more of the handle to see fewer.`);
    await find(page, "cellar_1");
    expect(visible(page)).not.toContain("These are the first");
  });
});

describe("whose page it is", () => {
  it("never shows one person's list to the next", async () => {
    const { page } = await open(async (ada) => { await follow(await member("bo_example", "Bo Example"), ada); });
    const cy = await member("cy_example", "Cy Example");
    const answer = later();
    server.account = cy.account;
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    await sessionChanged();
    expect(visible(page)).not.toContain("Bo Example");
    await answer.release();
    expect(visible(page)).toContain("Nobody is waiting for your answer.");
    expect(visible(page)).not.toContain("Bo Example");
  });

  it("sends nothing for someone else who is signed in now", async () => {
    const { ada, page } = await open(async (one) => { await follow(await member("bo_example", "Bo Example"), one); });
    server.account = (await member("cy_example", "Cy Example")).account;
    await press(page, "Let them follow: Bo Example");
    expect(said(page)).toEqual([PEOPLE_REFUSALS.ACCOUNT_CHANGED.message]);
    const answer = later();
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    await backToTab();
    expect(visible(page)).not.toContain(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    await answer.release();
    expect(visible(page)).not.toContain("Bo Example");
    const waiting = await server.world.reader(ada.account).read({ view: "requests" });
    expect(waiting.ok && waiting.value.people).toHaveLength(1);
  });

  it("tells a visitor that the last answer was not saved for someone who is gone", async () => {
    const { page } = await open(everyList);
    server.onSend = async () => { server.account = null; return refusal("ACCOUNT_CHANGED"); };
    await press(page, "Let them follow: Cy Example");
    expect(visible(page)).toContain("You're signed out");
    expect(said(page)).toEqual(["What was last sent from this page was not saved, because the account on this device changed."]);
  });

  it("doesn't deny an answer without a reply when someone else is signed in by the next one", async () => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: offline, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    Object.assign(server, { onSend: async () => refusal("ACCOUNT_CHANGED"), onRead: passOn });
    await press(page, "Let them follow: Cy Example");
    expect(said(page)).toContain(`${PEOPLE_REFUSALS.ACCOUNT_CHANGED.message} We still don't know if what you sent before that was saved.`);
  });

  it.each([["without an answer", losesAnswers, true], ["still on its way", () => new Promise<Response>(() => {}), true], ["refused", async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS"), false]] as const)(
    "tells a visitor that the sign-in ended while something was open, and nothing else: %s", async (_, network, opened) => {
      const { page } = await open(everyList);
      Object.assign(server, { onSend: network, onRead: noLists });
      await press(page, "Let them follow: Cy Example");
      server.onRead = passOn;
      server.account = null;
      await backToTab();
      expect(said(page)).toEqual(opened ? ["The sign-in ended before we knew if everything you sent was saved. Sign in again to see what is stored."] : []);
    });

  it.each(["not joined", "turned off"])("tells nobody about someone else's open answer when an account that is %s was here in between", async (between) => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: offline, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    if (between === "not joined") Object.assign(server, { account: await server.world.addAccount(), onRead: passOn });
    else server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    await sessionChanged();
    Object.assign(server, { account: null, onRead: passOn });
    await sessionChanged();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
  });

  it("finds out that the profile was closed on another device when a list is opened", async () => {
    const { page } = await open(everyList);
    await as(server.account!, { kind: "delete_account", currentPassword: "an invented password" });
    await press(page, "Followers");
    expect(visible(page)).toContain("Join with this account to find people and follow them.");
  });

  it.each(["SETUP_AUTH_REQUIRED", "words and no code", "another account"] as const)("asks once who is here when a list is refused for that, and then says so: %s", async (why) => {
    let lists = 0;
    const refuses = async (reply: () => Promise<Response>) => {
      const answer = await reply(), body = await answer.clone().json();
      if (!("people" in body)) return answer;
      lists += 1;
      return why === "another account" ? Response.json({ ...body, accountId: "00000000-0000-4000-8000-000000000099" }) : why === "words and no code" ? signInAgain() : refusal(why);
    };
    server.onRead = refuses;
    const { page } = await open(everyList);
    await act(async () => {});
    expect([lists, said(page)[0], names(page, "Requests")]).toEqual([2, `${PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message}Sign in`, []]);
    server.onRead = passOn;
    await press(page, "Try again");
    expect(names(page, "Requests")).toEqual(["Cy Example"]);
    // A list was read since then, so it asks once more.
    server.onRead = refuses;
    await backToTab();
    expect(lists).toBe(4);
  });

  it("starts over for a new profile of the same account", async () => {
    const { page } = await open(everyList);
    await find(page, "cy_example");
    expect(visible(page)).toContain("1 person found.");
    await as(server.account!, { kind: "delete_account", currentPassword: "an invented password" });
    await as(server.account!, { kind: "join", handle: "ada_again", displayName: "Ada Again", age: { oldEnough: true, ruleVersion: "age-1", country: "ES" }, consent: { agreed: true, version: "membership-test-1" } });
    await backToTab();
    expect(visible(page)).not.toContain("1 person found.");
    expect(names(page, "Requests")).toEqual([]);
  });

  it("asks a visitor to sign in, and someone who has not joined to join", async () => {
    let page = await mount(await PeoplePage({ searchParams: Promise.resolve({}) }));
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/login?next=%2Fpilot%2Fpeople");
    await cleanup();
    server.account = await server.world.addAccount({ restaurant: true });
    page = await mount(await PeoplePage({ searchParams: Promise.resolve({}) }));
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/pilot/people/join");
  });

  it("reads who is here again when the sign-in ended before a list was read", async () => {
    let reads = 0;
    server.onRead = async (reply) => { reads += 1; if (reads === 2) server.account = null; return reads === 2 ? signInAgain() : reply(); };
    const { page } = await open();
    await act(async () => {});
    expect(visible(page)).toContain("You're signed out");
  });

  it("has no red button and 44 px targets", async () => {
    const { page } = await open(async (ada) => { await follow(await member("bo_example", "Bo Example"), ada); });
    expect(page.querySelector('[data-tone="primary"]')).toBeNull();
    for (const control of page.querySelectorAll("a, button, input")) expect(control.className, control.outerHTML).toMatch(/(?:^| )min-h-(?:11|12)(?: |$)/);
    // Somebody who speaks to the page says what they see on the button.
    for (const named of page.querySelectorAll("button[aria-label]")) expect(named.getAttribute("aria-label")).toContain(named.textContent);
  });
});
