import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS, type Audience } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import PeoplePage from "./page";
import { as, backToTab, button, installPeopleServer, later, leaveTab, member, said, server, visible, yes } from "./people.test-helper";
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
/** In milliseconds. The buttons take no press for a moment after they change, so time passes before each press that is no double tap. */
let clock = 0;
beforeEach(() => { clock += 10_000; vi.spyOn(performance, "now").mockImplementation(() => clock); });
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const NO_ANSWER = "We didn't get an answer, so we don't know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const ASKED = "You asked to follow them. They haven't answered yet.", FOLLOWS = "You follow them.";

/** Ada is signed in and looks at Bo's page. */
async function open(audience: Audience = "members") {
  const ada = await member("ada", "Ada Example"), bo = await member("bo_example", "Bo Example", audience);
  server.account = ada.account;
  const page = await mount(await PeoplePage({ searchParams: Promise.resolve({ id: bo.memberId }) }));
  return { ada, bo, page, press: (name: string) => { clock += 1_000; return click(button(page, name)); } };
}
/** A press so soon after the last change. `detail` is 1 for a finger or a mouse, and 0 for a key. */
const quick = (page: Element, name: string, detail: 0 | 1) => act(async () => {
  clock += 200;
  button(page, name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
});
/** The whole part with the button. It has the focus when what had it is gone. */
const part = (page: Element) => page.querySelector('[role="group"][aria-label="Follow"]');
const names = (page: Element) => [...part(page)?.querySelectorAll("button") ?? []].map((one) => one.textContent);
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
    // Not on "Follow": a second Enter would follow again.
    expect(document.activeElement).toBe(part(page));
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

  it("doesn't send a tap on one thing as another when the page changes under the finger", async () => {
    const { bo, page, press } = await open("followers");
    await press("Ask to follow");
    await setAudience(bo.account, "members", 1);
    await backToTab();
    await quick(page, "Follow now", 1);
    expect(sent()).toEqual(["follow"]);
    await setAudience(bo.account, "followers", 2);
    clock += 1_000;
    await backToTab();
    await quick(page, "Take back your request", 1);
    expect(sent()).toEqual(["follow"]);
  });

  it("says that they haven't answered when the profile closed since it was read, also while it can't be read again", async () => {
    const { bo, page, press } = await open();
    await setAudience(bo.account, "followers", 2);
    server.onSend = async (reply) => { server.onRead = lost; return reply(); };
    await press("Follow");
    expect([names(page), said(page).includes(ASKED)]).toEqual([["Take back your request"], true]);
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

  it.each([["tap", 1], ["Enter", 0]] as const)("takes a double %s as one, so that it doesn't take back what it just asked", async (_, detail) => {
    const { page, press } = await open("followers");
    await press("Ask to follow");
    await quick(page, "Take back your request", detail);
    expect([names(page), sent()]).toEqual([["Take back your request"], ["follow"]]);
    await press("Take back your request");
    expect(sent()).toEqual(["follow", "unfollow"]);
  });

  it("doesn't take the second half of a double tap on the link that led here", async () => {
    const { page } = await open();
    await quick(page, "Follow", 1);
    expect(sent()).toEqual([]);
  });

  it("leaves the focus where the reader went while it was saving", async () => {
    const { page, press } = await open(), wait = later(), elsewhere = document.createElement("button");
    page.append(elsewhere);
    await press("Follow");
    await press("Unfollow");
    server.onSend = async (reply) => { await wait.wait; return reply(); };
    await press("Yes, unfollow");
    elsewhere.focus();
    await wait.release();
    expect([names(page), document.activeElement]).toEqual([["Follow"], elsewhere]);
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
    expect([names(page), said(page), keys()]).toEqual([["Follow"], ["You don't follow them any more."], 2]);
  });

  it("says that a lost answer isn't known, also when the page could not be read after the press before it", async () => {
    const { page, press } = await open();
    server.onSend = async (reply) => { server.onRead = lost; return reply(); };
    await press("Follow");
    await press("Unfollow");
    server.onSend = lost;
    await press("Yes, unfollow");
    expect(said(page)).toContain(NO_ANSWER);
    server.onRead = passOn;
    await backToTab();
    expect([names(page), said(page)]).toEqual([["Yes, unfollow", "Keep following"], [NO_ANSWER]]);
    server.onSend = passOn;
    await press("Yes, unfollow");
    expect([names(page), keys()]).toEqual([["Follow"], 2]);
  });

  it("doesn't take a yes from the other side for an answer to taking the request back", async () => {
    const { ada, bo, page, press } = await open("followers");
    await press("Ask to follow");
    await yes(bo, ada);
    server.onSend = lost;
    await press("Take back your request");
    expect([names(page), said(page)]).toEqual([["Unfollow"], [NO_ANSWER, FOLLOWS]]);
    server.onSend = passOn;
    await press("Unfollow");
    await press("Yes, unfollow");
    expect([names(page), said(page), keys()]).toEqual([["Ask to follow"], ["You don't follow them any more."], 2]);
  });

  it("takes a new request for the end of the follow before it", async () => {
    const { ada, bo, page, press } = await open();
    await press("Follow");
    await press("Unfollow");
    server.onSend = async (reply) => { server.onRead = lost; return savedButLost(reply); };
    await press("Yes, unfollow");
    expect(said(page)).toContain(NO_ANSWER);
    // Meanwhile Bo's profile is for followers, and Ada asks from another device.
    await setAudience(bo.account, "followers", 2);
    await as(ada.account, { kind: "follow", memberId: bo.memberId });
    server.onRead = passOn;
    server.onSend = passOn;
    await backToTab();
    expect([names(page), said(page)]).toEqual([["Take back your request"], [ASKED]]);
    await press("Take back your request");
    await backToTab();
    expect([names(page), keys()]).toEqual([["Ask to follow"], 3]);
  });

  it("knows of two presses which one is still open", async () => {
    const { bo, page, press } = await open("followers");
    await press("Ask to follow");
    await setAudience(bo.account, "members", 1);
    await backToTab();
    server.onSend = async (reply) => { server.onRead = lost; return savedButLost(reply); };
    await press("Take back your request");
    server.onSend = async () => Response.json({ code: "SAFETY_SUSPENDED", message: "Your account is suspended." }, { status: 403 });
    await press("Follow now");
    expect(said(page)).toContain(`Your account is suspended. ${STILL_UNKNOWN}`);
    server.onRead = passOn;
    await click(button(page, "Try again"));
    expect([names(page), said(page)]).toEqual([["Follow"], ["Your account is suspended."]]);
  });

  it("keeps the key of what is being sent when it is pressed twice", async () => {
    const { ada, bo, page, press } = await open();
    server.onSend = savedButLost;
    await press("Follow");
    await as(bo.account, { kind: "remove_follower", memberId: ada.memberId });
    await backToTab();
    // The first key is over. This press gets a new one, and its answer is lost too.
    server.onSend = lost;
    clock += 1_000;
    await act(async () => { button(page, "Follow").click(); button(page, "Follow").click(); });
    server.onSend = passOn;
    await press("Follow");
    expect([names(page), sent().length, keys()]).toEqual([["Unfollow"], 3, 2]);
  });

  it("brings the focus to why it didn't work when the button lost it", async () => {
    const { page, press } = await open(), wait = later();
    await press("Follow");
    await press("Unfollow");
    server.onSend = async () => { await wait.wait; return lost(); };
    await press("Yes, unfollow");
    // A browser takes the focus from a button that is switched off. Here something that goes away stands in for that.
    const gone = page.appendChild(document.createElement("button"));
    gone.focus();
    gone.remove();
    await wait.release();
    expect([document.activeElement, document.activeElement?.textContent?.startsWith(NO_ANSWER)]).toEqual([part(page), true]);
  });

  it("says why, with the way out, until the reader has been elsewhere", async () => {
    const { ada, page, press } = await open();
    await as(ada.account, { kind: "set_consent", consent: { agreed: false, version: "membership-test-1" } });
    await press("Follow");
    expect([names(page), said(page)]).toEqual([["Follow"], [`${PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message}Answer on Your profile`]]);
    await as(ada.account, { kind: "set_consent", consent: { agreed: true, version: "membership-test-1" } });
    await leaveTab();
    await backToTab();
    expect(said(page)).toEqual([]);
    // Another lane's refusal comes with its own words.
    server.onSend = async () => Response.json({ code: "SAFETY_SUSPENDED", message: "Your account is suspended." }, { status: 403 });
    await press("Follow");
    expect(said(page)).toEqual(["Your account is suspended."]);
  });

  it("keeps saying why until somebody could read it", async () => {
    const { page, press } = await open(), answer = later(), check = later();
    server.onSend = async () => { await answer.wait; return Response.json({ code: "SAFETY_SUSPENDED", message: "Your account is suspended." }, { status: 403 }); };
    await press("Follow");
    await leaveTab();
    await answer.release();
    // Back for a moment, while the page still checks who is here.
    server.onRead = async (reply) => { await check.wait; return reply(); };
    await backToTab();
    expect(said(page)).not.toContain("Your account is suspended.");
    await leaveTab();
    await check.release();
    await backToTab();
    expect(said(page)).toEqual(["Your account is suspended."]);
    await leaveTab();
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("keeps saying why when the page was being read at that moment", async () => {
    const { page, press } = await open(), slow = later();
    server.onRead = async (reply) => { const answer = await reply(); if ((await answer.clone().json()).view !== "me") await slow.wait; return answer; };
    await backToTab();
    server.onSend = async () => Response.json({ code: "SAFETY_SUSPENDED", message: "Your account is suspended." }, { status: 403 });
    await press("Follow");
    await slow.release();
    expect([names(page), said(page)]).toEqual([["Follow"], ["Your account is suspended."]]);
  });

  it.each([["a refusal", "SAFETY_SLOW_DOWN", 429], ["a fault", "PEOPLE_UNAVAILABLE", 503]] as const)("doesn't let %s deny an earlier press that may have been saved", async (_, code, status) => {
    const { page, press } = await open();
    server.onSend = lost;
    await press("Follow");
    server.onSend = async () => Response.json({ code, message: "Try again later." }, { status });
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
