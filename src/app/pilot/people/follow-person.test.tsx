import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS, type Audience } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import PeoplePage from "./page";
import { as, backToTab, button, installPeopleServer, later, member, said, server, visible, yes } from "./people.test-helper";
import { STILL_UNKNOWN } from "./use-command";

// The button is tried on a person's page, as it is used. Only the parts of the other lanes are left out.
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
// The same object each time, as the real one is: the page reads itself again when it changes.
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../safety/block-button", () => ({ BlockButton: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));
vi.mock("../shell/person-panels", () => ({ PersonPanels: () => <p>Shared with followers</p> }));
vi.mock("../inbox/person-panel", () => ({ PersonPanel: () => null }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const NO_ANSWER = "We didn't get an answer, so we don't know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const ASKED = "You asked to follow them. They haven't answered yet.", FOLLOWS = "You follow them.";

/** Ada is signed in and looks at Bo's page. */
async function open(audience: Audience = "members") {
  const ada = await member("ada", "Ada Example"), bo = await member("bo_example", "Bo Example", audience);
  server.account = ada.account;
  const page = await mount(await PeoplePage({ searchParams: Promise.resolve({ id: bo.memberId }) }));
  return { ada, bo, page, press: (name: string) => click(button(page, name)) };
}
const names = (page: Element) => [...page.querySelectorAll('[role="group"][aria-label="Follow"] button')].map((one) => one.textContent);
const sent = () => server.sent.map(({ kind }) => kind);
const keys = () => new Set(server.sent.map((one) => "operationKey" in one ? one.operationKey : null)).size;
const lost = async () => new Response("Bad gateway", { status: 502 });
/** It is done, and the answer doesn't arrive. */
const savedButLost = async (reply: () => Promise<Response>) => { await reply(); return lost(); };
const passOn = (reply: () => Promise<Response>) => reply();
const setAudience = (account: string, audience: Audience, expectedVersion: number) => as(account, { kind: "save_profile", expectedVersion, displayName: "Bo Example", audience });

describe("following from someone's page", () => {
  it("follows at once when the profile is open to members, and asks before it ends that", async () => {
    const { page, press } = await open();
    expect([names(page), said(page)]).toEqual([["Follow"], []]);
    button(page, "Follow").focus();
    await press("Follow");
    expect([names(page), said(page), document.activeElement?.textContent]).toEqual([["Unfollow"], [FOLLOWS], "Unfollow"]);
    await press("Unfollow");
    const question = page.querySelector('[role="group"][aria-label="Unfollow"]');
    expect(document.activeElement).toBe(question);
    expect(question?.textContent).toContain("You stop seeing what Bo Example shares with followers.");
    await press("Keep following");
    expect([document.activeElement?.textContent, sent()]).toEqual(["Unfollow", ["follow"]]);
    await press("Unfollow");
    await press("Yes, unfollow");
    expect([names(page), said(page), sent()]).toEqual([["Follow"], ["You don't follow them any more."], ["follow", "unfollow"]]);
    expect(document.activeElement?.textContent).toBe("Follow");
  });

  it("asks someone who is open to followers, takes that back, and shows more after a yes", async () => {
    const { ada, bo, page, press } = await open("followers");
    await press("Ask to follow");
    expect([names(page), said(page)]).toEqual([["Take back your request"], [ASKED]]);
    await press("Take back your request");
    expect([names(page), said(page)]).toEqual([["Ask to follow"], ["You took back your request."]]);
    await press("Ask to follow");
    expect(visible(page)).not.toContain("Shared with followers");
    await yes(bo, ada);
    await backToTab();
    expect([names(page), said(page)]).toEqual([["Unfollow"], [FOLLOWS]]);
    expect(visible(page)).toContain("Shared with followers");
    await press("Unfollow");
    await press("Yes, unfollow");
    expect(names(page)).toEqual(["Ask to follow"]);
    expect(visible(page)).not.toContain("Shared with followers");
  });

  it("offers to follow now when the profile opened while the request waited", async () => {
    const { bo, page, press } = await open("followers");
    await press("Ask to follow");
    await setAudience(bo.account, "members", 1);
    await backToTab();
    expect(names(page)).toEqual(["Follow now", "Take back your request"]);
    await press("Take back your request");
    expect([names(page), said(page)]).toEqual([["Follow"], ["You took back your request."]]);
    await setAudience(bo.account, "followers", 2);
    await backToTab();
    await press("Ask to follow");
    await setAudience(bo.account, "members", 3);
    await backToTab();
    await press("Follow now");
    expect([names(page), said(page)]).toEqual([["Unfollow"], [FOLLOWS]]);
  });

  it("closes the question when the follow has ended elsewhere meanwhile, and doesn't open it again by itself", async () => {
    const { ada, bo, page, press } = await open();
    await press("Follow");
    await press("Unfollow");
    await as(bo.account, { kind: "remove_follower", memberId: ada.memberId });
    await backToTab();
    expect(names(page)).toEqual(["Follow"]);
    await press("Follow");
    expect(names(page)).toEqual(["Unfollow"]);
  });
});

describe("a press", () => {
  it("sends once however often it is pressed, and keeps the focus while it saves", async () => {
    const { page, press } = await open(), wait = later();
    server.onSend = async (reply) => { await wait.wait; return reply(); };
    button(page, "Follow").focus();
    await press("Follow");
    const pressed = button(page, "Saving…");
    await click(pressed);
    expect([document.activeElement, pressed.disabled, pressed.getAttribute("aria-disabled")]).toEqual([pressed, false, "true"]);
    await wait.release();
    expect([pressed.textContent, pressed.getAttribute("aria-disabled"), document.activeElement, sent()]).toEqual(["Unfollow", null, pressed, ["follow"]]);
  });

  it("goes by the answer when the page can't be read after it", async () => {
    const { page, press } = await open();
    server.onSend = async (reply) => { server.onRead = lost; return reply(); };
    await press("Follow");
    expect([names(page), said(page).includes(FOLLOWS)]).toEqual([["Unfollow"], true]);
  });

  it("takes a double tap as one, so that it doesn't take back what it just asked", async () => {
    const { page } = await open("followers");
    const tap = (name: string) => act(async () => { button(page, name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await backToTab();
    clock.mockReturnValue(20_000);
    await tap("Ask to follow");
    clock.mockReturnValue(20_200);
    await tap("Take back your request");
    expect([names(page), sent()]).toEqual([["Take back your request"], ["follow"]]);
    clock.mockReturnValue(21_000);
    await tap("Take back your request");
    expect(sent()).toEqual(["follow", "unfollow"]);
  });
});

describe("when a press doesn't work", () => {
  it("says that it isn't known, and sends the same again", async () => {
    const { page, press } = await open();
    server.onSend = lost;
    await press("Follow");
    expect([names(page), said(page)]).toEqual([["Follow"], [NO_ANSWER]]);
    // Nothing came of it so far, and it may still arrive.
    await backToTab();
    expect(said(page)).toEqual([NO_ANSWER]);
    server.onSend = passOn;
    await press("Follow");
    expect([names(page), said(page), sent(), keys()]).toEqual([["Unfollow"], [FOLLOWS], ["follow", "follow"], 1]);
  });

  it("finds out by itself that it was saved, and follows anew after that has ended", async () => {
    const { ada, bo, page, press } = await open();
    server.onSend = savedButLost;
    await press("Follow");
    expect([names(page), said(page)]).toEqual([["Unfollow"], [FOLLOWS]]);
    server.onSend = passOn;
    await as(bo.account, { kind: "remove_follower", memberId: ada.memberId });
    await backToTab();
    expect([names(page), said(page)]).toEqual([["Follow"], []]);
    // With the key of the first press, the server would only repeat its old answer.
    await press("Follow");
    await backToTab();
    expect([names(page), keys()]).toEqual([["Unfollow"], 2]);
  });

  it("keeps the question open when the yes to it got no answer", async () => {
    const { page, press } = await open();
    await press("Follow");
    await press("Unfollow");
    server.onSend = lost;
    await press("Yes, unfollow");
    expect(said(page)).toEqual([NO_ANSWER]);
    server.onSend = passOn;
    await press("Yes, unfollow");
    expect([names(page), said(page)]).toEqual([["Follow"], ["You don't follow them any more."]]);
  });

  it("says why, with the way out, until the page is read again", async () => {
    const { ada, page, press } = await open();
    await as(ada.account, { kind: "set_consent", consent: { agreed: false, version: "membership-test-1" } });
    await press("Follow");
    expect([names(page), said(page)]).toEqual([["Follow"], [`${PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message}Answer on Your profile`]]);
    await as(ada.account, { kind: "set_consent", consent: { agreed: true, version: "membership-test-1" } });
    await backToTab();
    expect(said(page)).toEqual([]);
    // Another lane's refusal comes with its own words.
    server.onSend = async () => Response.json({ code: "SAFETY_SUSPENDED", message: "Your account is suspended." }, { status: 403 });
    await press("Follow");
    expect(said(page)).toEqual(["Your account is suspended."]);
  });

  it("doesn't let a refusal deny an earlier press that may have been saved", async () => {
    const { page, press } = await open();
    server.onSend = lost;
    await press("Follow");
    server.onSend = async () => Response.json({ code: "SAFETY_SLOW_DOWN", message: "Try again later." }, { status: 429 });
    await press("Follow");
    expect(said(page)).toEqual([`Try again later. ${STILL_UNKNOWN}`]);
  });

  it("goes with the page when this person can't be found any more", async () => {
    const { ada, bo, page, press } = await open();
    await server.world.block(bo.account, ada.account);
    await press("Follow");
    expect(visible(page)).toContain("We can't find that person");
    expect(names(page)).toEqual([]);
  });

  it("lets the page say what is missing when it is about the reader", async () => {
    const { ada, page, press } = await open();
    await server.world.outdate(ada.account, "age");
    await press("Follow");
    expect(said(page).join()).toContain(PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message);
    expect([names(page), visible(page).includes("Bo Example")]).toEqual([[], false]);
  });

  it("finds out who is here when the sign-in has ended, or somebody else signed in", async () => {
    const { page, press } = await open("everyone");
    server.account = null;
    await press("Follow");
    expect(names(page)).toEqual([]);
    expect(said(page).join()).toContain("Nobody is signed in here any more.");
    await cleanup();
    const second = await openAgain();
    server.account = (await member("cy_example", "Cy Example")).account;
    await click(button(second, "Follow"));
    expect(said(second).join()).toContain("The account on this device changed.");
    expect([names(second), await follows()]).toEqual([["Follow"], 0]);
  });
});

/** Di looks at Ed's page. */
async function openAgain() {
  const di = await member("di_example", "Di Example"), ed = await member("ed_example", "Ed Example", "everyone");
  server.account = di.account;
  return mount(await PeoplePage({ searchParams: Promise.resolve({ id: ed.memberId }) }));
}
/** How many people the account that is signed in now follows. */
async function follows(): Promise<number> {
  const answer = await server.world.reader(server.account).read({ view: "following" });
  return answer.ok ? answer.value.people.length : NaN;
}
