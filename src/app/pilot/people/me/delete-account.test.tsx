import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPeopleWorld } from "@/domains/pilot/people/fake";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { cleanup, mount } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, refusal, said, server, sessionChanged, visible } from "../people.test-helper";
import { ENDED } from "../use-me";
import { age, CLOSED as CLOSED_ELSEWHERE, consent, dropFocus, elsewhere, leaves, losesAnswers, offline, passOn, send as sendForm, type as typeName, UNKNOWN } from "./me.test-helper";
import MyProfilePage from "./page";

/** Deleting the account, or closing the profile of one that stays, on the profile page. */
vi.mock("next/link", () => ({ default: ({ children, prefetch: _prefetch, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const PASSWORD = "an invented password";
const OPENER = "Delete my account", LAST = "Delete my account for good", KEEP = "Keep my account", NOT_NOW = "Not now";
const CLOSED = "Your profile is closed. Your account and your bottles are still here.";
const HALF = "Your profile is closed, but we couldn't confirm that the account is deleted.", HALF_DONE = `${HALF} Send it again.`;
const NO_ANSWER = "We didn't get an answer, so we don't know if anything was deleted. Check the connection and send it again. Doing it twice does no harm.";
const EARLIER = "We still don't know if the try before this one worked.";
const LEFT = "The sign-in ended before we knew if the account was deleted. A deleted account can't sign in, so try that to find out.";
const LEFT_PROFILE = "The sign-in ended before we knew if the profile was closed. Sign in again to find out.";
const join = (handle: string) => ({ kind: "join" as const, handle, displayName: "Ada Example", age, consent });

type Kind = { marked?: boolean; restaurant?: boolean; joined?: boolean };
async function open({ marked = true, restaurant = false, joined = true }: Kind = {}) {
  server.account = await server.world.addAccount({ email: "ada@example.test", password: PASSWORD, marked, restaurant });
  if (joined) await elsewhere(join("ada"));
  return mount(<MyProfilePage />);
}
const press = (page: Element, name: string) => act(async () => { const one = button(page, name); one.focus(); one.click(); });
const type = (page: Element, password: string) => { field(page, "currentPassword").value = password; };
const submit = (page: Element) => act(async () => { field(page, "currentPassword").form!.requestSubmit(); });
/** Opens the question, types the password and sends it. */
async function leave(page: Element, { opener = OPENER, password = PASSWORD } = {}) {
  if (button(page, opener)) await press(page, opener);
  type(page, password);
  await submit(page);
}
const stands = async () => { const me = await server.world.reader(server.account).read({ view: "me" }); return me.ok ? me.value.state : me.code; };
const keys = () => server.sent.map((command) => "operationKey" in command ? command.operationKey : null);
/** What this page tells the other tabs. */
function listen() {
  let heard: string[] = [];
  vi.stubGlobal("BroadcastChannel", class { postMessage({ type: what }: { type: string }) { heard = [...heard, what]; } close() {} });
  return { heard: () => heard, forget: () => { heard = []; } };
}

describe("deleting an account that joining made", () => {
  it("asks a second time and for the password, deletes it, and then says so without a name", async () => {
    const page = await open();
    sessionStorage.setItem("terroir:pilot-setup:someone:draft:venue", "typed");
    expect(document.activeElement).toBe(document.body);
    expect(visible(page)).toContain("First download your data, save any photos you want to keep, take your address off tastings you planned, and delete messages and tasting notes that you don't want to stay. You can't do any of this afterwards.To hide all messages and tasting notes from this profile, take back your agreement first.");
    await press(page, OPENER);
    const form = field(page, "currentPassword").form!;
    expect([document.activeElement, visible(form), field(page, "username").value]).toEqual([form, expect.stringContaining("Signed in as ada@example.test"), "ada@example.test"]);
    await submit(page);
    expect([server.sent.length, document.activeElement, visible(form)]).toEqual([0, field(page, "currentPassword"), expect.stringContaining("Type your current password.")]);
    type(page, PASSWORD);
    await submit(page);
    expect([server.sent.length, await stands(), sessionStorage.length]).toEqual([1, "SETUP_AUTH_REQUIRED", 0]);
    expect(visible(page)).toContain("Your account is deletedNobody is signed in on this device now.");
    expect(page.innerHTML).not.toMatch(/ada|Ada/);
    expect([document.activeElement?.getAttribute("role"), page.querySelector("a")!.getAttribute("href")]).toEqual(["status", "/login"]);
  });

  it("shows whoever comes back to the tab only that nobody is signed in", async () => {
    const page = await open();
    await leave(page);
    await backToTab();
    expect([visible(page).includes("deleted"), visible(page).includes("You're signed out"), said(page)]).toEqual([false, true, []]);
  });

  it("tells the person who looked at something else meanwhile, and keeps that when only the connection comes back", async () => {
    const page = await open(), answer = later();
    server.onSend = async (reply) => { await answer.wait; const sent = await reply(); server.onRead = offline; return sent; };
    await leave(page);
    const tab = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await backToTab();
    await answer.release();
    tab.mockRestore();
    await backToTab();
    expect(visible(page)).toContain("Your account is deleted");
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(visible(page)).toContain("Your account is deleted");
    await backToTab();
    expect([visible(page).includes("deleted"), visible(page).includes("You're signed out")]).toEqual([false, true]);
  });

  it.each([1, 2])("tells the person whose answer comes only after they looked away and back: %s times", async (times) => {
    const page = await open(), answer = later(), tab = vi.spyOn(document, "visibilityState", "get");
    server.onSend = async (reply) => { const sent = await reply(); await answer.wait; return sent; };
    await leave(page);
    const away = async () => { tab.mockReturnValue("hidden"); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); };
    const back = async () => { tab.mockReturnValue("visible"); await backToTab(); };
    await away();
    await back();
    expect(said(page)).toEqual([LEFT]);
    if (times === 2) await away();
    await answer.release();
    if (times === 2) await back();
    expect(visible(page)).toContain("Your account is deleted");
    await away();
    await back();
    expect(visible(page)).not.toContain("deleted");
  });

  it("says so to the next person too, and never of a try of theirs that has no answer", async () => {
    const page = await open();
    await leave(page);
    for (const [handle, onSend, words] of [["bea", losesAnswers, LEFT], ["cleo", passOn, "Your account is deleted"]] as const) {
      server.account = await server.world.addAccount({ email: `${handle}@example.test`, password: PASSWORD, marked: true });
      await elsewhere(join(handle));
      await sessionChanged();
      server.onSend = onSend;
      await leave(page);
      expect([visible(page).includes(words), visible(page).includes("Your account is deleted")]).toEqual([true, onSend === passOn]);
    }
  });

  it.each([[true, OPENER], [false, "Delete this account"]] as const)("waits for a copy of the data that is still being read: with a profile is %s", async (joined, opener) => {
    const page = await open({ joined }), slow = later();
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:test/1", revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    server.onRead = async (reply) => { const answer = await reply(); await slow.wait; return answer; };
    await press(page, "Download my data");
    server.onRead = passOn;
    await press(page, opener);
    type(page, PASSWORD);
    await submit(page);
    expect([server.sent, button(page, LAST).disabled, visible(page).includes("Your data is still being copied. Wait for that first.")]).toEqual([[], true, true]);
    await slow.release();
    await vi.waitFor(() => expect(button(page, LAST).disabled).toBe(false));
    expect(visible(page)).not.toContain("still being copied");
    await submit(page);
    expect(visible(page)).toContain("Your account is deleted");
  });

  it("tells every other tab at once", async () => {
    const tabs = listen(), page = await open();
    tabs.forget();
    await leave(page);
    expect(tabs.heard()).toEqual(["session-changed"]);
  });

  it("holds the page and sends one for two presses", async () => {
    const page = await open(), answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await press(page, OPENER);
    type(page, PASSWORD);
    await act(async () => { const { form } = field(page, "currentPassword"); for (let press = 0; press < 2; press += 1) form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect([server.sent.length, button(page, "Deleting…").disabled, button(page, NOT_NOW).disabled, field(page, "currentPassword").readOnly, await leaves()]).toEqual([1, true, true, true, false]);
    expect([visible(page).includes("Your answer is still on its way."), visible(page).includes("We don't know")]).toEqual([true, false]);
    await answer.release();
    expect(visible(page)).toContain("Your account is deleted");
  });

  it("empties the field after a wrong password, and keeps the account when they stop", async () => {
    const page = await open();
    await press(page, OPENER);
    await submit(page);
    expect(visible(page)).toContain("Type your current password.");
    await leave(page, { password: "a guess" });
    expect(visible(page)).not.toContain("Type your current password.");
    expect([said(page), field(page, "currentPassword").value, document.activeElement]).toEqual([[PEOPLE_REFUSALS.PEOPLE_PASSWORD_WRONG.message], "", field(page, "currentPassword")]);
    await press(page, KEEP);
    expect([said(page), field(page, "currentPassword"), document.activeElement, await stands()]).toEqual([[], null, button(page, OPENER), "joined"]);
  });

  it.each([["a wrong password", "PEOPLE_PASSWORD_WRONG"], ["too many tries", "PEOPLE_TOO_MANY_ATTEMPTS"]] as const)("gives the form the focus back after %s, and leaves it alone when the person went on", async (_, code) => {
    const page = await open(), away = document.body.appendChild(document.createElement("button"));
    for (const went of [false, true]) {
      const answer = later();
      server.onSend = async () => { await answer.wait; return refusal(code); };
      await leave(page);
      act(() => { if (went) away.focus(); else dropFocus(); });
      await answer.release();
      const input = field(page, "currentPassword");
      expect(document.activeElement).toBe(went ? away : code === "PEOPLE_PASSWORD_WRONG" ? input : input.form);
    }
    away.remove();
  });

  it("can't be started again from the button while the first try is on its way", async () => {
    const page = await open(), answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await leave(page);
    server.onRead = offline;
    await backToTab();
    await press(page, "Clear what I typed");
    server.onRead = passOn;
    await backToTab();
    expect([field(page, "currentPassword"), button(page, OPENER).disabled]).toEqual([null, true]);
    await answer.release();
    expect(visible(page)).toContain("Your account is deleted");
  });

  it("takes away what was said before it, also when that was about a save without an answer", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await backToTab();
    field(page, "agreed").checked = true;
    await sendForm(page, "Read the new terms");
    expect(said(page)).toEqual(["You agreed to the member terms."]);
    await typeName(page, "Ada Marlow");
    server.onSend = losesAnswers;
    server.onRead = offline;
    await sendForm(page);
    const answer = later();
    Object.assign(server, { onRead: passOn, onSend: async (reply: () => Promise<Response>) => { await answer.wait; return reply(); } });
    await leave(page);
    expect(said(page)).not.toContain("You agreed to the member terms.");
    await answer.release();
    await backToTab();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
  });

  it("doesn't keep the password for whoever sees the page next", async () => {
    const page = await open();
    await press(page, OPENER);
    type(page, PASSWORD);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(field(page, "currentPassword").value).toBe("");
    type(page, PASSWORD);
    server.onRead = offline;
    await backToTab();
    await press(page, "Clear what I typed");
    server.onRead = passOn;
    await backToTab();
    expect([field(page, "currentPassword"), button(page, OPENER).disabled]).toEqual([null, false]);
    expect(JSON.stringify([{ ...sessionStorage }, { ...localStorage }])).not.toContain(PASSWORD);
  });

  it("leaves out the agreement once it is taken back, and offers the way out for joining that was never finished", async () => {
    const page = await open();
    await elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } });
    await backToTab();
    expect(visible(page)).not.toContain("take back your agreement first");
    // Hidden or not, they are still there, and nobody can sign in to delete them.
    expect(visible(page)).toContain("delete messages and tasting notes that you don't want to stay. You can't do any of this afterwards.");
    expect(visible(page)).toContain("Messages and tasting notes from this profile stay hidden from the people who could read them.");
    await cleanup();
    const other = await open({ joined: false });
    expect(visible(other)).toContain("Delete this accountYou can't sign in with it again, and its photos are deleted.");
    // The profile may be closed already. This page doesn't know whether their messages are hidden.
    expect(visible(other)).toContain("If it had a profile, messages and tasting notes from it stay, and you can't delete them afterwards.");
    expect(visible(other)).toContain("If this account had a profile, join again to copy or delete your notes from club tastings.");
    expect(visible(other)).not.toMatch(/Former member|stay hidden/);
    await leave(other, { opener: "Delete this account" });
    expect(visible(other)).toContain("Your account is deleted");
  });

  it("can't be done here without an email address, and says so when that can't be read", async () => {
    server.email = null;
    const page = await open();
    await press(page, OPENER);
    expect(visible(page)).toContain("We can't show which account is signed in right now.");
    vi.mocked(fetch).mockImplementation(async () => Response.json({ accountId: server.account, email: null }));
    await press(page, "Show the account");
    expect([visible(page).includes("We can't check a password without an email address"), field(page, "currentPassword"), button(page, LAST), button(page, KEEP).disabled]).toEqual([true, null, undefined, false]);
  });
});

describe("closing the profile of an account that stays", () => {
  const CLOSE = { opener: "Close my profile" };

  it("says what stays, and shows at once that there is no profile, also when that can't be read yet", async () => {
    const page = await open({ marked: false });
    expect(visible(page)).toContain("Your sign-in, your bottles and any restaurant you work in stay as they are.");
    expect(visible(page)).toContain("Your posts, comments, reviews, prices, listings, watched wines and lesson progress are deleted");
    expect(visible(page)).toContain("You leave your chats, clubs and producer teams. A club without another organiser closes, and a team without another manager ends.");
    expect(visible(page)).toContain("posts you wrote for a producer's page, what you wrote about a club and its tastings, and the amounts you offered sellers, without your name");
    // The account stays, so some of it can be done later too.
    expect(visible(page)).toContain("You can't open your messages here afterwards, and your notes only if you join again.");
    expect(visible(page)).not.toContain("You can't do any of this afterwards.");
    expect(visible(page)).toContain("Messages you sent and your notes from club tastings stay with the people who could read them, under the name “Former member”.");
    server.onRead = offline;
    await leave(page, CLOSE);
    await vi.waitFor(() => expect(button(page, "Try again")).toBeDefined());
    server.onRead = passOn;
    await press(page, "Try again");
    expect([said(page), visible(page).includes("You don't have a profile"), button(page, "Close my profile"), await stands()]).toEqual([[CLOSED], true, undefined, "not_joined"]);
    // They may join again, and that profile is not the one that was closed.
    await elsewhere(join("ada_two"));
    await backToTab();
    expect(visible(page)).toContain("@ada_two");
    await elsewhere({ kind: "delete_account", currentPassword: PASSWORD });
    await backToTab();
    expect(said(page)).toEqual([CLOSED_ELSEWHERE]);
  });

  it("puts the focus on the answer", async () => {
    const page = await open({ marked: false });
    await leave(page, CLOSE);
    expect([document.activeElement?.textContent, document.activeElement?.getAttribute("role")]).toEqual([CLOSED, "status"]);
  });

  it("has the rest of the app read again who is here", async () => {
    for (const onSend of [passOn, losesAnswers]) {
      const page = await open({ marked: false });
      let checks = 0;
      const count = () => { checks += 1; };
      window.addEventListener("terroir:session-changed", count);
      server.onSend = onSend;
      await leave(page, CLOSE);
      window.removeEventListener("terroir:session-changed", count);
      expect([said(page), checks]).toEqual([[CLOSED], 1]);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("says that an account stays that a restaurant uses, also when there was no profile", async () => {
    const page = await open({ marked: true, restaurant: true, joined: false });
    await leave(page, { opener: "Delete this account" });
    expect(said(page)).toEqual(["This account stays, because a restaurant uses it. It has no profile."]);
  });

  it("offers nothing to an account that has nothing here, and nothing to clear either", async () => {
    for (const marked of [true, false]) {
      const page = await open({ marked, joined: false });
      server.onRead = offline;
      await backToTab();
      expect(button(page, "Clear what I typed") !== undefined).toBe(marked);
      server.onRead = passOn;
      await cleanup();
    }
    const page = await open({ marked: false, joined: false });
    expect([visible(page).includes("You don't have a profile"), visible(page).includes("Delete"), visible(page).includes("Close your")]).toEqual([true, false, false]);
  });
});

describe("joining again after that", () => {
  it.each([[{ marked: false }, "Close my profile"], [{ marked: true, restaurant: true, joined: false }, "Delete this account"]] as const)("doesn't say above a new profile that there is none: %o", async (kind, opener) => {
    const page = await open(kind);
    await leave(page, { opener });
    await elsewhere(join("ada_two"));
    await backToTab();
    expect([visible(page).includes("@ada_two"), said(page)]).toEqual([true, []]);
  });

  it("nor when the first answer comes again only then", async () => {
    const page = await open({ marked: false });
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await leave(page, { opener: "Close my profile" });
    await elsewhere(join("ada_two"));
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await submit(page);
    expect([visible(page).includes("@ada_two"), said(page)]).toEqual([true, []]);
  });
});

describe("without an answer", () => {
  it("sends the same try again, keeps the password for it, and never says that anything is kept", async () => {
    const page = await open();
    server.onSend = offline;
    await leave(page);
    await submit(page);
    expect([said(page), field(page, "currentPassword").value, document.activeElement]).toEqual([[NO_ANSWER], PASSWORD, field(page, "currentPassword").form]);
    await press(page, NOT_NOW);
    expect([said(page), document.activeElement]).toEqual([[NO_ANSWER], button(page, OPENER)]);
    server.onSend = async () => refusal("PEOPLE_PASSWORD_WRONG");
    await leave(page, { password: "a guess" });
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.PEOPLE_PASSWORD_WRONG.message} ${EARLIER}`]);
    server.onSend = passOn;
    await leave(page);
    expect([new Set(keys()).size, visible(page).includes("Your account is deleted")]).toEqual([1, true]);
  });

  it("says nothing of a refusal about a profile that was made since", async () => {
    const page = await open({ marked: false });
    await leave(page, { opener: "Close my profile", password: "a guess" });
    await elsewhere({ kind: "delete_account", currentPassword: PASSWORD });
    await elsewhere(join("ada_two"));
    await backToTab();
    expect([visible(page).includes("@ada_two"), said(page)]).toEqual([true, [CLOSED_ELSEWHERE]]);
  });

  it("doesn't call a refused try half done when the profile is closed elsewhere after it", async () => {
    const page = await open({ marked: true, restaurant: true });
    await leave(page, { password: "a guess" });
    await elsewhere({ kind: "delete_account", currentPassword: PASSWORD });
    await backToTab();
    expect([said(page), visible(page).includes("You don't have a profile")]).toEqual([[CLOSED_ELSEWHERE], true]);
  });

  it("drops a refusal when the sign-in ends, also for the same person who comes back", async () => {
    const page = await open(), ada = server.account;
    await leave(page, { password: "a guess" });
    for (const account of [null, ada]) {
      server.account = account;
      await sessionChanged();
      expect([said(page), visible(page).includes("You're signed out")]).toEqual([[], account === null]);
    }
  });

  it("takes a new key after a clear refusal", async () => {
    const page = await open();
    for (const password of ["a guess", "another guess"]) await leave(page, { password });
    expect([new Set(keys()).size, said(page)]).toEqual([2, [PEOPLE_REFUSALS.PEOPLE_PASSWORD_WRONG.message]]);
  });

  it("says that the sign-in ended when the account was deleted after all, and nothing of it to the next person", async () => {
    const tabs = listen(), page = await open();
    server.onSend = losesAnswers;
    tabs.forget();
    await leave(page);
    expect(tabs.heard()).toEqual(["account-recheck"]);
    expect([said(page), visible(page).includes("You're signed out")]).toEqual([[LEFT], true]);
    expect(page.innerHTML).not.toMatch(/ada@|Ada/);
    // Whoever comes back to the tab reads that something was sent, and not what.
    await backToTab();
    expect(said(page)).toEqual([ENDED.text]);
    server.account = await server.world.addAccount({ marked: true });
    await sessionChanged();
    expect([said(page), button(page, "Delete this account").disabled]).toEqual([[], false]);
  });

  it("speaks only of the profile where the account would have stayed", async () => {
    const page = await open({ marked: false });
    server.onSend = offline;
    await leave(page, { opener: "Close my profile" });
    server.account = null;
    await sessionChanged();
    expect(said(page)).toEqual([LEFT_PROFILE]);
    // Someone signed in and out again in another tab.
    await sessionChanged();
    expect(said(page)).toEqual([ENDED.text]);
  });

  it("finds out that the profile was closed, without calling that another device", async () => {
    const page = await open({ marked: false });
    server.onSend = losesAnswers;
    await leave(page, { opener: "Close my profile" });
    expect([said(page), visible(page).includes("You don't have a profile")]).toEqual([[CLOSED], true]);
    expect(document.activeElement?.textContent).toBe(CLOSED);
  });

  it("leaves the focus with someone who is in the navigation when it finds that out, and says it once", async () => {
    const page = await open({ marked: false }), answer = later(), menu = document.body.appendChild(document.createElement("button"));
    server.onSend = async (reply) => { await reply(); await answer.wait; throw new TypeError("offline"); };
    await leave(page, { opener: "Close my profile" });
    act(() => menu.focus());
    // A read is quicker than the answer, which may still say more.
    await backToTab();
    expect([said(page), visible(page).includes("You don't have a profile")]).toEqual([[], true]);
    await answer.release();
    expect([said(page), document.activeElement]).toEqual([[CLOSED], menu]);
    menu.remove();
  });

  it("goes on when the profile is closed and the account is still there", async () => {
    const page = await open({ marked: true, restaurant: true });
    server.onSend = losesAnswers;
    await leave(page);
    expect([said(page), visible(page).includes("You don't have a profile")]).toEqual([[HALF_DONE], true]);
    const answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await leave(page, { opener: "Delete this account" });
    expect(said(page)).toEqual([]);
    await answer.release();
    expect([new Set(keys()).size, said(page)]).toEqual([1, [CLOSED]]);
  });

  it.each(["PEOPLE_PASSWORD_WRONG", "PEOPLE_TOO_MANY_ATTEMPTS"] as const)("says why the next try after that was refused, and what is still open: %s", async (code) => {
    const page = await open({ marked: true, restaurant: true });
    server.onSend = losesAnswers;
    await leave(page);
    // The form went with the profile, and the words are in the part that is there now.
    expect([visible(document.activeElement!).startsWith("Delete this account"), visible(document.activeElement!).includes(HALF_DONE)]).toEqual([true, true]);
    server.onSend = async () => refusal(code);
    await leave(page, { opener: "Delete this account" });
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS[code].message} ${HALF}`]);
  });

  it("leaves the focus with someone who is in the navigation when only the account is left", async () => {
    const page = await open({ marked: true, restaurant: true }), answer = later(), menu = document.body.appendChild(document.createElement("button"));
    server.onSend = async (reply) => { await reply(); await answer.wait; throw new TypeError("offline"); };
    await leave(page);
    act(() => menu.focus());
    await answer.release();
    expect([said(page), document.activeElement]).toEqual([[HALF_DONE], menu]);
    menu.remove();
  });

  it("doesn't take a new profile for the one it tried to close", async () => {
    const page = await open({ marked: false });
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await leave(page, { opener: "Close my profile" });
    await elsewhere(join("ada_two"));
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await backToTab();
    expect([visible(page).includes("@ada_two"), said(page)]).toEqual([true, [CLOSED_ELSEWHERE]]);
    await leave(page, { opener: "Close my profile" });
    expect([new Set(keys()).size, await stands(), said(page)]).toEqual([2, "not_joined", [CLOSED]]);
  });

  it("looks again by itself when the connection is back", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await leave(page);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(said(page)).toEqual([LEFT]);
  });
});

describe("when someone else is signed in", () => {
  it("changes nothing of theirs, and tells them only that what was sent wasn't done", async () => {
    const page = await open();
    await press(page, OPENER);
    type(page, PASSWORD);
    server.account = await server.world.addAccount({ email: "bea@example.test", password: PASSWORD, marked: true });
    await submit(page);
    expect([await stands(), said(page), field(page, "currentPassword")]).toEqual(["not_joined", [PEOPLE_REFUSALS[ACCOUNT_CHANGED].message], null]);
  });

  it.each([false, true])("remembers a try before the refused one, and not the refused one: tried before is %s", async (before) => {
    const page = await open(), bea = await server.world.addAccount({ email: "bea@example.test", marked: true });
    Object.assign(server, { onSend: offline, onRead: offline });
    if (before) await leave(page);
    else { await press(page, OPENER); type(page, PASSWORD); }
    // Nobody is signed in any more when the page asks who that is.
    Object.assign(server, { onSend: async (reply: () => Promise<Response>) => { const sent = await reply(); server.account = null; return sent; }, onRead: passOn, account: bea });
    await submit(page);
    expect([said(page).includes(LEFT), visible(page).includes("You're signed out")]).toEqual([before, true]);
  });

  it.each(["someone else", "the same person"])("is free for whoever signs in while the try is on its way: %s", async (who) => {
    const page = await open(), answer = later(), ada = server.account!;
    server.onSend = async () => { await answer.wait; throw new TypeError("offline"); };
    await leave(page);
    expect(await leaves()).toBe(false);
    server.account = who === "someone else" ? await server.world.addAccount({ email: "bea@example.test", password: PASSWORD, marked: true }) : ada;
    if (who === "someone else") await elsewhere(join("bea"));
    await sessionChanged();
    const mine = who === "someone else" ? [] : [NO_ANSWER];
    expect([visible(page).includes(who === "someone else" ? "@bea" : "@ada"), button(page, OPENER).disabled, await leaves(), said(page)]).toEqual([true, false, true, mine]);
    await answer.release();
    expect(said(page)).toEqual(mine);
    server.onSend = passOn;
    await leave(page);
    expect([visible(page).includes("Your account is deleted"), new Set(keys()).size]).toEqual([true, who === "someone else" ? 2 : 1]);
  });

  it.each(["the profile", "the agreement"])("tells them so also when %s was sent before the deletion, and is refused after it", async (what) => {
    const page = await open(), bea = await server.world.addAccount({ email: "bea@example.test", marked: true }), answer = later();
    await press(page, OPENER);
    type(page, PASSWORD);
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    if (what === "the profile") { await typeName(page, "Ada Marlow"); await sendForm(page); } else { await press(page, "Take back my agreement"); await press(page, "Yes, take it back"); }
    Object.assign(server, { onSend: offline, onRead: offline });
    await submit(page);
    Object.assign(server, { onRead: passOn, account: bea });
    await answer.release();
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS[ACCOUNT_CHANGED].message} ${UNKNOWN}`]);
  });

  it("says nothing of an answer that comes after that, and has every tab ask who is here", async () => {
    const tabs = listen(), page = await open(), answer = later();
    server.onSend = async (reply) => { const sent = await reply(); await answer.wait; return sent; };
    await leave(page);
    server.account = await server.world.addAccount({ marked: true });
    await sessionChanged();
    tabs.forget();
    await answer.release();
    expect([tabs.heard(), said(page), visible(page).includes("Your account is deleted")]).toEqual([["account-recheck"], [], false]);
  });

  it.each([["the deletion", "the deletion"], ["the deletion", "the agreement"], ["the deletion", "the profile"], ["the profile", "the deletion"], ["the agreement", "the deletion"]])("tells them that something else is still open: refused is %s, open is %s", async (refused, unanswered) => {
    const page = await open(), bea = await server.world.addAccount({ email: "bea@example.test", marked: true });
    const send: Record<string, () => Promise<void>> = {
      "the deletion": async () => { if (!field(page, "currentPassword")) await press(page, OPENER); type(page, PASSWORD); await submit(page); },
      "the profile": async () => { await typeName(page, "Ada Marlow"); await sendForm(page); },
      "the agreement": async () => { await press(page, "Take back my agreement"); await press(page, "Yes, take it back"); },
    };
    // The form asks who is here when it opens, and that has to be Ada still.
    if (refused === "the deletion") await press(page, OPENER);
    Object.assign(server, { onSend: offline, onRead: offline });
    await send[unanswered]!();
    Object.assign(server, { onSend: passOn, onRead: passOn, account: bea });
    await send[refused]!();
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS[ACCOUNT_CHANGED].message} ${UNKNOWN}`]);
  });

  it("still doesn't know what the try did after a moment in which the account here was turned off", async () => {
    const page = await open();
    server.onSend = offline;
    await leave(page);
    server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    await backToTab();
    expect(visible(page)).toContain("This account is turned off");
    server.onRead = passOn;
    await backToTab();
    expect([said(page), visible(page).includes("@ada")]).toEqual([[NO_ANSWER], true]);
  });
});
