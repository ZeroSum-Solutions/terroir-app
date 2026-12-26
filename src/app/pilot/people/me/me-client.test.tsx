import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPeopleWorld } from "@/domains/pilot/people/fake";
import { AUDIENCES, PEOPLE_REFUSALS, type Audience, type MemberCommand } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, refusal, said, server, sessionChanged, visible, words } from "../people.test-helper";
import MyProfilePage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const age = { oldEnough: true, ruleVersion: "age-1", country: "ES" }, consent = { agreed: true, version: "membership-test-1" };
type Asked = MemberCommand extends infer C ? C extends MemberCommand ? Omit<C, "version" | "accountId" | "operationKey"> : never : never;
/** Does something outside the page, as another tab or device of the same person would. */
async function elsewhere(asked: Asked, accountId = server.account!) {
  const answer = await server.world.reader(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), ...asked } as Extract<MemberCommand, { kind: "join" }>);
  expect(answer.ok).toBe(true);
}
async function member(handle = "ada", displayName = "Ada Example") {
  const account = await server.world.addAccount();
  await elsewhere({ kind: "join", handle, displayName, age, consent }, account);
  return account;
}
async function open(prepare?: () => Promise<void>) {
  server.account = await member();
  await prepare?.();
  return mount(<MyProfilePage />);
}
async function stored() {
  const result = await server.world.reader(server.account).read({ view: "me" });
  if (!result.ok || result.value.state !== "joined") throw new Error("Not joined");
  return result.value;
}

const alertOf = (page: Element) => [...page.querySelectorAll('[role="alert"]')].find((one) => !one.closest("[hidden]"))?.textContent ?? null;
const statusOf = (page: Element) => [...page.querySelectorAll('[role="status"]')].find((one) => !one.closest("[hidden]"))?.textContent ?? null;
const level = (page: Element, audience: Audience) => page.querySelector<HTMLInputElement>(`input[value="${audience}"]`)!;
const type = (page: Element, name: string) => act(async () => {
  const input = field(page, "displayName");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const send = (page: Element, label = "Your profile") => act(async () => {
  page.querySelector(`form[aria-label="${label}"]`)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
});
const reds = (page: Element) => [...page.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent);
const picked = (page: Element) => AUDIENCES.filter((audience) => level(page, audience).checked);
const canSave = (page: Element) => !button(page, "Save my profile").disabled;
/** The network from here on: nothing arrives, or what arrives is done and its answer is lost. */
const offline = async () => { throw new TypeError("offline"); };
const losesAnswers = async (reply: () => Promise<Response>) => { await reply(); throw new TypeError("offline"); };
const passOn = (reply: () => Promise<Response>) => reply();
async function leaves() {
  let left = true;
  await act(async () => { left = window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot" } })); });
  return left;
}

const AFTER_ALL = "What you sent before was saved after all.";
const UNKNOWN = "We still don't know if what you sent before that was saved.";
const CLOSED = "Your earlier profile was closed on another page or device. Nothing you changed on it is kept.";

describe("a member's profile", () => {
  it("shows the name, the handle and who can see it, which is followers at first", async () => {
    const page = await open();
    expect(field(page, "displayName").value).toBe("Ada Example");
    expect(visible(page)).toContain("@ada");
    expect(AUDIENCES.map((audience) => level(page, audience).checked)).toEqual([false, false, true, false]);
    expect(visible(page)).toContain("your profile never shows your email address, your country, your bottles or where you keep them");
    expect(field(page, "handle")).toBeNull();
    expect(button(page, "Save my profile").disabled).toBe(true);
    expect(await leaves()).toBe(true);
    for (const [audience, tells] of [
      ["everyone", /people without an account.*follow you at once/], ["members", /joined Terroir.*follow you at once/],
      ["followers", /Other members see only your name.*ask to follow you/], ["only_me", /name still shows on anything you share/],
    ] as const) expect(level(page, audience).closest("label")!.textContent, audience).toMatch(tells);
    expect(visible(page)).toContain("People who follow you already keep following you.");
  });

  it("saves the name and the audience, says so, and shows what is stored", async () => {
    const page = await open();
    await type(page, "  Ada of the Cellar ");
    await click(level(page, "members"));
    expect(await leaves()).toBe(false);
    expect(alertOf(page)).toMatch(/Your changes aren't saved/);
    await send(page);
    expect(await stored()).toMatchObject({ profile: { displayName: "Ada of the Cellar", audience: "members" } });
    expect(server.sent).toMatchObject([{ kind: "save_profile", accountId: server.account, expectedVersion: 1 }]);
    expect(statusOf(page)).toBe("Saved.");
    expect(document.activeElement?.textContent).toBe("Saved.");
    expect([field(page, "displayName").value, level(page, "members").checked, button(page, "Save my profile").disabled]).toEqual(["Ada of the Cellar", true, true]);
    expect(await leaves()).toBe(true);
    await click(level(page, "only_me"));
    await send(page);
    expect(await stored()).toMatchObject({ profile: { audience: "only_me", displayName: "Ada of the Cellar" } });
  });

  it("refuses a name that can't be used beside the field, and sends nothing", async () => {
    const page = await open();
    for (const [name, said] of [["", /Type the name/], ["@ada", /can't be used/], ["Name hidden", /can't be used/]] as const) {
      await type(page, name);
      await send(page);
      expect(words(page, "displayName"), name).toMatch(said);
      expect(document.activeElement).toBe(field(page, "displayName"));
    }
    expect(server.sent).toEqual([]);
    await click(button(page, "Undo my changes"));
    expect([field(page, "displayName").value, field(page, "displayName").getAttribute("aria-invalid")]).toEqual(["Ada Example", null]);
  });

  it("keeps the changes when the profile changed on another device, and shows what is stored now", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await elsewhere({ kind: "save_profile", expectedVersion: 1, displayName: "Ada from my phone", audience: "members" });
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_PROFILE_STALE.message);
    expect(visible(page)).toContain("Saved now: Ada from my phone, seen by Members.");
    expect([field(page, "displayName").value, level(page, "everyone").checked]).toEqual(["Ada from my phone", true]);
    await send(page);
    expect(await stored()).toMatchObject({ profile: { displayName: "Ada from my phone", audience: "everyone" } });
    expect(visible(page)).not.toContain("Saved now");
  });

  it("never says that a save failed when no answer came, and finds out by itself when it was made", async () => {
    const page = await open();
    await click(level(page, "members"));
    server.onSend = async () => { throw new TypeError("offline"); };
    await send(page);
    expect(alertOf(page)).toMatch(/we don't know if this was saved/);
    expect(level(page, "members").checked).toBe(true);
    expect(sessionStorage).toHaveLength(1);
    server.onSend = async (reply) => { await reply(); throw new TypeError("offline"); };
    await send(page);
    const [first, second] = server.sent as { operationKey: string }[];
    expect(second.operationKey).toBe(first.operationKey);
    expect([statusOf(page), alertOf(page)]).toEqual(["Saved.", null]);
    expect(button(page, "Save my profile").disabled).toBe(true);
    await cleanup();
    expect(sessionStorage).toHaveLength(0);
  });

  it("sends one save for two presses", async () => {
    const page = await open();
    const answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await click(level(page, "members"));
    await send(page);
    await send(page);
    expect(server.sent).toHaveLength(1);
    expect(button(page, "Saving…").disabled).toBe(true);
    expect([field(page, "displayName").readOnly, page.querySelector("fieldset")!.disabled, button(page, "Undo my changes")]).toEqual([true, true, undefined]);
    expect(await leaves()).toBe(false);
    expect(alertOf(page)).toMatch(/still being saved/);
    await answer.release();
    expect(statusOf(page)).toBe("Saved.");
  });
});

describe("another device, or no answer", () => {
  const phone = (change: Partial<{ displayName: string; audience: Audience; expectedVersion: number }>) =>
    elsewhere({ kind: "save_profile", expectedVersion: 1, displayName: "Ada Example", audience: "only_me", ...change });

  it("follows what another device stored in a field that is back at what it was", async () => {
    const page = await open();
    await click(level(page, "members"));
    await click(level(page, "followers"));
    await phone({});
    await backToTab();
    expect([picked(page), canSave(page)]).toEqual([["only_me"], false]);
    await type(page, "Ada of the Cellar");
    await send(page);
    expect(await stored()).toMatchObject({ profile: { displayName: "Ada of the Cellar", audience: "only_me" } });
  });

  it("never writes over a change from another device before it has been shown", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await phone({});
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_PROFILE_STALE.message);
    expect(await stored()).toMatchObject({ profile: { audience: "only_me" } });
    expect(visible(page)).toContain("Saved now: Ada Example, seen by Only me.Your own changes are still above.");
    await send(page);
    expect(await stored()).toMatchObject({ profile: { audience: "everyone" } });
  });

  it("shows it beside the changes as soon as it has been read, for as long as they are not saved", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await phone({});
    await backToTab();
    const both = "Saved now: Ada Example, seen by Only me.Your own changes are still above.";
    expect([picked(page), visible(page).includes(both)]).toEqual([["everyone"], true]);
    await type(page, "Ada of the Cellar");
    expect(visible(page)).toContain(both);
    // It has been shown, so nothing is refused for it.
    await send(page);
    expect([said(page), await stored()]).toEqual([["Saved."], expect.objectContaining({ profile: expect.objectContaining({ audience: "everyone", displayName: "Ada of the Cellar" }) as object })]);
    expect(visible(page)).not.toContain("Saved now");
  });

  it("shows it also after a refusal whose reason is gone", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await click(level(page, "everyone"));
    await send(page);
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    await phone({});
    await backToTab();
    expect([picked(page), visible(page).includes("Saved now: Ada Example, seen by Only me.")]).toEqual([["everyone"], true]);
  });

  it("keeps what was chosen when a lost save went through and another device then stored something else", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await phone({ expectedVersion: 2 });
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await backToTab();
    expect(said(page)[0]).toBe("We couldn't confirm that save, and your profile has changed since.");
    expect(picked(page)).toEqual(["everyone"]);
    await send(page);
    expect([said(page), await stored()]).toEqual([["Saved."], expect.objectContaining({ profile: expect.objectContaining({ audience: "everyone" }) as object })]);
  });

  it("says what happened when the first answer to a save comes after another device stored something else", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await phone({ expectedVersion: 2 });
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await send(page);
    expect([said(page), picked(page)]).toEqual([["Your changes were saved. After that, your profile was changed on another page or device."], ["only_me"]]);
  });

  it("doesn't take a refusal for the answer to the save before it", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await click(level(page, "followers"));
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await send(page);
    expect(alertOf(page)).toBe(`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} We still don't know if what you sent before that was saved.`);
    expect([picked(page), canSave(page)]).toEqual([["followers"], true]);
    await click(level(page, "members"));
    expect(alertOf(page)).toMatch(/we don't know if this was saved/);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(visible(page)).toContain("Saved now: Ada Example, seen by Everyone.");
  });

  it("shows what is stored also when a refusal, or a save without an answer, is all that is left of the changes", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await phone({ audience: "everyone" });
    await send(page);
    const everyone = "Saved now: Ada Example, seen by Everyone.";
    expect([alertOf(page), canSave(page), visible(page).includes(everyone), visible(page).includes("Your own changes")]).toEqual([PEOPLE_REFUSALS.PEOPLE_PROFILE_STALE.message, false, true, false]);
    await click(level(page, "members"));
    Object.assign(server, { onSend: offline, onRead: offline });
    await send(page);
    await click(button(page, "Undo my changes"));
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await phone({ expectedVersion: 2, displayName: "Ada from my phone", audience: "everyone" });
    await backToTab();
    expect(said(page)).toEqual(["We couldn't confirm that save, and your profile has changed since.", "Saved now: Ada from my phone, seen by Everyone."]);
  });

  it("says nothing about an earlier save, and nothing of its own, while a save is on its way", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: offline, onRead: offline });
    await send(page);
    expect(said(page)).toHaveLength(1);
    const reply = later();
    server.onSend = async (answer) => { const done = await answer(); await reply.wait; return done; };
    server.onRead = passOn;
    await type(page, "Ada of the Cellar");
    await send(page);
    expect(said(page)).toEqual([]);
    // A read sees what this very save stored. That is no change from another device.
    await backToTab();
    expect([(await stored()).profile.displayName, said(page)]).toEqual(["Ada of the Cellar", []]);
    await reply.release();
    expect(said(page)).toEqual(["Saved."]);
  });

  it("stops saying Saved, when a read found that out, as soon as something else is typed", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    server.onSend = losesAnswers;
    await send(page);
    expect(said(page)).toEqual(["Saved."]);
    await type(page, "Ada of the Cellar");
    expect(said(page)).toEqual([]);
  });

  it("never turns a part that isn't built into a doubt", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    server.onSend = async () => Response.json({ code: "not_ready", message: "Not ready." }, { status: 503 });
    await send(page);
    expect(alertOf(page)).toBe("Not ready.");
    await click(button(page, "Undo my changes"));
    expect([said(page), canSave(page)]).toEqual([[], false]);
  });

  it("reads again after a refusal once the connection is back", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await phone({});
    server.onRead = offline;
    await send(page);
    expect(visible(page)).not.toContain("Saved now");
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(visible(page)).toContain("Saved now: Ada Example, seen by Only me.");
  });

  it("follows a new name from another device when only a space was typed behind the old one", async () => {
    const page = await open();
    await type(page, "Ada Example ");
    expect(canSave(page)).toBe(false);
    await phone({ displayName: "Ada from my phone" });
    await backToTab();
    expect([field(page, "displayName").value, canSave(page), visible(page).includes("Saved now")]).toEqual(["Ada from my phone", false, false]);
    // Nor is the new name with a space, once that name is stored.
    await type(page, "Ada of the Cellar ");
    await phone({ expectedVersion: 2, displayName: "Ada of the Cellar" });
    await backToTab();
    expect([canSave(page), visible(page).includes("Saved now")]).toEqual([false, false]);
    await phone({ expectedVersion: 3, displayName: "Ada once more" });
    await backToTab();
    expect(field(page, "displayName").value).toBe("Ada once more");
  });

  it("keeps saying that it doesn't know, whatever is chosen next, until it has read what is stored", async () => {
    for (const next of ["choose", "undo"] as const) {
      const page = await open();
      await click(level(page, "everyone"));
      Object.assign(server, { onSend: losesAnswers, onRead: offline });
      await send(page);
      expect(await leaves()).toBe(false);
      expect(said(page).join()).toMatch(/Save them again to be sure\. If you undo them here and leave, they may still have been saved\./);
      if (next === "choose") await click(level(page, "followers"));
      else {
        await click(button(page, "Undo my changes"));
        expect(document.activeElement).toBe(field(page, "displayName"));
      }
      expect([picked(page), canSave(page), await leaves()]).toEqual([["followers"], true, true]);
      expect(alertOf(page)).toMatch(/we don't know if this was saved/);
      Object.assign(server, { onSend: passOn, onRead: passOn });
      await send(page);
      // This one was refused, which says nothing about the first.
      expect(said(page)).toEqual([AFTER_ALL, "Saved now: Ada Example, seen by Everyone."]);
      expect(picked(page)).toEqual(["everyone"]);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("knows what the first save did also when a read says so while the second is on its way", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await click(level(page, "only_me"));
    const reply = later();
    Object.assign(server, { onSend: async () => { await reply.wait; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); }, onRead: passOn });
    await send(page);
    await backToTab();
    expect(said(page)).toEqual(["Saved now: Ada Example, seen by Everyone.Your own changes are still above. Check them before you save."]);
    await reply.release();
    expect([said(page)[0], picked(page)]).toEqual([AFTER_ALL, ["only_me"]]);
  });

  it("still knows it when more has changed before the second is answered", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await click(level(page, "followers"));
    const reply = later();
    Object.assign(server, { onSend: async () => { await reply.wait; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); }, onRead: passOn });
    await send(page);
    await backToTab();
    await server.world.outdate(server.account!, "age");
    await backToTab();
    await reply.release();
    expect(said(page)).toEqual([AFTER_ALL, "Saved now: Ada Example, seen by Everyone."]);
  });

  it("says so too when they went back to what was stored before", async () => {
    for (const [change, back] of [
      [(page: Element) => click(level(page, "everyone")), (page: Element) => click(level(page, "followers"))],
      [async (page: Element) => type(page, "Ada of the Cellar"), async (page: Element) => type(page, "Ada Example")],
    ] as const) {
      const page = await open();
      await change(page);
      Object.assign(server, { onSend: losesAnswers, onRead: offline });
      await send(page);
      await back(page);
      server.onRead = passOn;
      await backToTab();
      expect(said(page)).toEqual([AFTER_ALL, expect.stringMatching(/^Saved now: Ada (Example, seen by Everyone|of the Cellar, seen by Followers)\.$/)]);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("says no more than that it is saved when they only sent the same again", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await send(page);
    expect(alertOf(page)).toBe(`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual(["Saved."]);
  });

  it("doesn't deny the first save either when someone else is signed in by the second", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    Object.assign(server, { onSend: passOn, onRead: passOn, account: await member("bea", "Bea Example") });
    await send(page);
    expect(visible(page)).toContain("@bea");
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.ACCOUNT_CHANGED.message} ${UNKNOWN}`]);
  });

  it("keeps knowing that a save arrived once it has read that", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    server.onSend = losesAnswers;
    await send(page);
    expect(said(page)).toEqual(["Saved."]);
    await phone({ expectedVersion: 2, audience: "members" });
    await backToTab();
    expect([said(page), picked(page)]).toEqual([["Your changes were saved. After that, your profile was changed on another page or device."], ["members"]]);
  });

  it("doesn't take a save that changed nothing for the end of the one before it, which can still arrive", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    let arrives!: () => Promise<Response>;
    server.onSend = async (reply) => { arrives = reply; throw new TypeError("offline"); };
    await send(page);
    await click(button(page, "Undo my changes"));
    server.onSend = passOn;
    await send(page);
    const open_ = "What you sent before got no answer, and could still arrive.", now = "Saved now: Ada Example, seen by Followers.";
    expect([said(page), document.activeElement?.textContent, canSave(page), picked(page)]).toEqual([[open_, now], open_, true, ["followers"]]);
    // True also beside a new choice, which is not saved.
    await click(level(page, "only_me"));
    expect(said(page)).toEqual([open_, `${now}Your own changes are still above. Check them before you save.`]);
    await click(level(page, "followers"));
    await arrives();
    await backToTab();
    expect([said(page), picked(page)]).toEqual([[AFTER_ALL, "Saved now: Ada Example, seen by Everyone."], ["everyone"]]);
    // One that is settled is not opened again.
    await click(level(page, "members"));
    await click(level(page, "everyone"));
    expect([said(page), canSave(page)]).toEqual([[], false]);
  });

  it("leaves the focus with someone who went on to the other form", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    const reply = later();
    server.onSend = async (answer) => { const done = await answer(); await reply.wait; return done; };
    await click(level(page, "only_me"));
    await send(page);
    act(() => field(page, "country").focus());
    await reply.release();
    expect([said(page), document.activeElement]).toEqual([["Saved."], field(page, "country")]);
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    const second = later();
    server.onSend = async (answer) => { await second.wait; return answer(); };
    await send(page, "Confirm your age");
    act(() => field(page, "displayName").focus());
    await second.release();
    expect([said(page).includes("Your age is confirmed."), document.activeElement]).toEqual([true, field(page, "displayName")]);
  });

  it("finds out by itself when the connection is back", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([said(page), picked(page), canSave(page)]).toEqual([["Saved."], ["everyone"], false]);
  });

  it("says what is stored when a lost save and another change can't be told apart", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    server.onSend = offline;
    await send(page);
    await phone({ displayName: "Ada from my phone" });
    await backToTab();
    expect(alertOf(page)).toBe("We couldn't confirm that save, and your profile has changed since.");
    expect(visible(page)).toContain("Saved now: Ada from my phone, seen by Only me.");
    // Nor when only the name differs from what was sent.
    await click(level(page, "members"));
    await send(page);
    await phone({ expectedVersion: 2, displayName: "Ada once more", audience: "members" });
    await backToTab();
    expect(alertOf(page)).toBe("We couldn't confirm that save, and your profile has changed since.");
    // Nor when the other change happens to be what they chose here next.
    await click(level(page, "everyone"));
    await send(page);
    await click(level(page, "only_me"));
    await phone({ expectedVersion: 3, displayName: "Ada once more", audience: "only_me" });
    await backToTab();
    expect(alertOf(page)).toBe("We couldn't confirm that save, and your profile has changed since.");
  });

  it("shows what a save that arrived late has stored, beside what is chosen now", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    await click(level(page, "only_me"));
    server.onRead = passOn;
    await backToTab();
    expect(picked(page)).toEqual(["only_me"]);
    expect(visible(page)).toContain("Saved now: Ada Example, seen by Everyone.Your own changes are still above.");
    // Not "Saved." beside a choice that is not.
    expect(said(page)[0]).toBe(AFTER_ALL);
  });

  it("doesn't turn a clear refusal into a doubt", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await send(page);
    await phone({});
    await backToTab();
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message);
    await click(level(page, "members"));
    expect(alertOf(page)).toBeNull();
  });

  it("keeps the refusal through a read that doesn't know its question yet", async () => {
    const page = await open();
    await phone({});
    server.onSend = async () => refusal("PEOPLE_AGE_NEEDED");
    await type(page, "Ada of the Cellar");
    await send(page);
    expect([alertOf(page), visible(page).includes("Saved now:")]).toEqual([PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message, true]);
  });

  it("says that its save was overtaken once another device has stored something else", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    await send(page);
    expect(statusOf(page)).toBe("Saved.");
    await phone({ expectedVersion: 2, displayName: "Ada from my phone" });
    await backToTab();
    const line = "Your changes were saved. After that, your profile was changed on another page or device.";
    expect([said(page), field(page, "displayName").value, picked(page)]).toEqual([[line], "Ada from my phone", ["only_me"]]);
  });

  it("shows what was saved even when it can't be read again", async () => {
    const page = await open();
    await type(page, "Ada of the Cellar");
    server.onRead = offline;
    field(page, "displayName").focus();
    await send(page);
    expect([field(page, "displayName").value, canSave(page)]).toEqual(["Ada of the Cellar", false]);
    expect(document.activeElement?.textContent).toBe("Saved.");
  });
});

describe("a missing answer", () => {
  it("asks for the age first, then the terms, with one red button each time", async () => {
    const page = await open(async () => { for (const what of ["age", "consent"] as const) await server.world.outdate(server.account!, what); });
    expect(reds(page)).toEqual(["Confirm my age"]);
    await send(page, "Confirm your age");
    expect(document.activeElement).toBe(field(page, "country"));
    expect([words(page, "country"), words(page, "oldEnough")]).toEqual([expect.stringContaining("Choose the country you live in."), expect.stringContaining("21 or older")]);
    expect(server.sent).toEqual([]);
    field(page, "country").value = "FR";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    expect(server.sent).toMatchObject([{ kind: "confirm_age", age: { country: "FR", oldEnough: true } }]);
    expect(statusOf(page)).toBe("Your age is confirmed.");
    expect(document.activeElement?.textContent).toBe("Your age is confirmed.");
    expect(reds(page)).toEqual(["Agree to the terms"]);
    expect(visible(page)).toContain("The member terms changed after you agreed.");
    expect(visible(page)).toContain("test build");
    await send(page, "Read the new terms");
    expect(document.activeElement).toBe(field(page, "agreed"));
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(await stored()).toMatchObject({ ageConfirmed: true, consent: "given" });
    expect(reds(page)).toEqual(["Save my profile"]);
  });

  it("tells someone who took back their agreement what that did, and what agreeing again brings back", async () => {
    const page = await open(() => elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } }));
    expect(visible(page)).toContain("nobody else sees your profile or what you shared, except moderators");
    expect(visible(page)).toContain("Until you agree, you can't share anything new, change your name or open your profile to more people.");
    field(page, "agreed").checked = true;
    await send(page, "Agree to the terms again");
    expect(await stored()).toMatchObject({ consent: "given" });
    expect(statusOf(page)).toBe("You agreed to the member terms.");
  });

  it("says that nobody sees the profile while it asks for the age first", async () => {
    const page = await open(async () => {
      await elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } });
      await server.world.outdate(server.account!, "age");
    });
    expect(reds(page)).toEqual(["Confirm my age"]);
    expect(visible(page)).toContain("You also took back your agreement to the member terms, so nobody else sees your profile now.");
  });

  it("doesn't ask again for what was just answered when the page can't be read again", async () => {
    const page = await open(async () => { for (const what of ["age", "consent"] as const) await server.world.outdate(server.account!, what); });
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    server.onRead = offline;
    await send(page, "Confirm your age");
    expect([statusOf(page), reds(page)]).toEqual(["Your age is confirmed.", ["Agree to the terms"]]);
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect([statusOf(page), reds(page)]).toEqual(["You agreed to the member terms.", ["Save my profile"]]);
  });

  it.each([
    ["the reply is lost", async (_: Element) => { server.onSend = losesAnswers; return async () => {}; }],
    ["they return to the tab before the reply", async (page: Element) => {
      const reply = later();
      server.onSend = async (answer) => { const done = await answer(); await reply.wait; return done; };
      return async () => { await backToTab(); expect(said(page)[0]).toBe("Your age is confirmed."); server.onRead = offline; await reply.release(); };
    }],
  ])("says that an answer is stored, and goes on to the next, when %s", async (_, start) => {
    const page = await open(async () => { for (const what of ["age", "consent"] as const) await server.world.outdate(server.account!, what); });
    const then = await start(page);
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    await then();
    expect([said(page), reds(page)]).toEqual([["Your age is confirmed."], ["Agree to the terms"]]);
    expect(document.activeElement?.textContent).toBe("Your age is confirmed.");
  });

  it("says once that an answer is stored, and not before it is known", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    const reply = later();
    server.onSend = async (answer) => { await reply.wait; return answer(); };
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual([]);
    await reply.release();
    expect(said(page)).toEqual(["You agreed to the member terms."]);
    const again = later();
    await server.world.outdate(server.account!, "consent");
    await backToTab();
    server.onSend = async (answer) => { const done = await answer(); await again.wait; return done; };
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    await backToTab();
    expect(document.activeElement?.textContent).toBe("You agreed to the member terms.");
    act(() => field(page, "displayName").focus());
    await again.release();
    expect(document.activeElement).toBe(field(page, "displayName"));
  });

  it("tells nobody else that an answer was stored, or that one is open", async () => {
    for (const their of ["complete", "outdated", "none"] as const) {
      const page = await open(() => server.world.outdate(server.account!, "age"));
      field(page, "country").value = "ES";
      field(page, "oldEnough").checked = true;
      Object.assign(server, { onSend: losesAnswers, onRead: offline });
      await send(page, "Confirm your age");
      Object.assign(server, { onSend: passOn, onRead: passOn, account: their === "none" ? await server.world.addAccount() : await member(`bea_${their}`, "Bea Example") });
      if (their === "outdated") await server.world.outdate(server.account!, "age");
      await sessionChanged();
      expect([visible(page).includes(their === "none" ? "Join with this account" : `@bea_${their}`), said(page)]).toEqual([true, []]);
      server.account = null;
      await sessionChanged();
      expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("doesn't ask again for an answer that a read overtook, when the next read fails", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    const reply = later();
    server.onSend = async (answer) => { await reply.wait; return answer(); };
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    await backToTab();
    expect(reds(page)).toEqual(["Saving…"]);
    server.onRead = offline;
    await reply.release();
    expect([said(page), reds(page)]).toEqual([["Your age is confirmed."], ["Save my profile"]]);
  });

  it("doesn't take a refusal for the reply to the answer before it, and reads again when the connection is back", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page, "Confirm your age");
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await send(page, "Confirm your age");
    expect(alertOf(page)).toBe(`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} We still don't know if what you sent before that was saved.`);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(said(page)).toEqual(["Your age is confirmed."]);
  });

  it("doesn't deny an answer without a reply when someone else is signed in by the next one", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page, "Confirm your age");
    Object.assign(server, { onSend: passOn, onRead: passOn, account: await member("bea", "Bea Example") });
    await send(page, "Confirm your age");
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.ACCOUNT_CHANGED.message} ${UNKNOWN}`]);
  });

  it("keeps what was filled in when the answer is refused, and says why", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    server.onSend = async () => refusal("PEOPLE_RULES_CHANGED");
    const reads = vi.mocked(fetch).mock.calls.length;
    await send(page, "Confirm your age");
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_RULES_CHANGED.message);
    expect(field(page, "country").value).toBe("ES");
    expect(vi.mocked(fetch).mock.calls.length).toBe(reads + 2);
  });

  it("takes the refusal away once its answer is given, and keeps the changes", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await type(page, "Ada of the Cellar");
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual(["You agreed to the member terms."]);
    await send(page);
    expect(await stored()).toMatchObject({ profile: { displayName: "Ada of the Cellar" } });
    expect(said(page)).toEqual(["Saved."]);
  });

  it("takes the refusal away also when the next question comes in its place", async () => {
    const page = await open(async () => { for (const what of ["age", "consent"] as const) await server.world.outdate(server.account!, what); });
    await type(page, "Ada of the Cellar");
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message);
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    expect([said(page), reds(page)]).toEqual([["Your age is confirmed."], ["Agree to the terms"]]);
  });

  it("keeps the refusal when its question is only asked now, in the place of another one", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    await server.world.outdate(server.account!, "age");
    await type(page, "Ada of the Cellar");
    await send(page);
    const why = PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message;
    expect([said(page), reds(page), document.activeElement?.textContent]).toEqual([[why], ["Confirm my age"], why]);
  });

  it("still lets the profile be shown to fewer people, and says why nothing else is saved", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await click(level(page, "everyone"));
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    expect(reds(page)).toEqual(["Agree to the terms"]);
    await click(level(page, "only_me"));
    await send(page);
    expect(await stored()).toMatchObject({ profile: { audience: "only_me" }, consent: "outdated" });
  });
});

describe("whose page it is", () => {
  it("is hidden on a return to the tab until the same person is confirmed, with what they typed", async () => {
    const page = await open();
    await type(page, "Typed and not saved");
    const answer = later();
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    await backToTab();
    expect(visible(page)).not.toContain("@ada");
    await answer.release();
    expect(visible(page)).toContain("@ada");
    expect(field(page, "displayName").value).toBe("Typed and not saved");
  });

  it("hides also what it last said on a return to the tab", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    field(page, "country").value = "FR";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    expect(said(page)).toContain("Your age is confirmed.");
    server.onRead = offline;
    await backToTab();
    expect(visible(page)).not.toContain("Your age is confirmed.");
  });

  it("can drop what was typed while it can't be confirmed whose page it is", async () => {
    const page = await open();
    await type(page, "Typed and not saved");
    server.onRead = offline;
    await backToTab();
    expect(visible(page)).not.toContain("@ada");
    await click(button(page, "Clear what I typed"));
    server.onRead = passOn;
    await backToTab();
    expect(field(page, "displayName").value).toBe("Ada Example");
  });

  it("keeps no sent words once the page is left, and shows none to the next person", async () => {
    const page = await open();
    await type(page, "Typed by Ada");
    server.onSend = offline;
    await send(page);
    expect(JSON.stringify({ ...sessionStorage })).toContain("Typed by Ada");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(sessionStorage).toHaveLength(0);
    const answer = later();
    server.onSend = async (reply) => { const made = await reply(); await answer.wait; return made; };
    await send(page);
    server.account = await member("bea", "Bea Example");
    await sessionChanged();
    await answer.release();
    expect([field(page, "displayName").value, said(page)]).toEqual(["Bea Example", []]);
    expect(visible(page)).not.toContain("Ada");
  });

  it("starts over for someone else, and saves nothing for them", async () => {
    const page = await open();
    const other = await member("bea", "Bea Example");
    await type(page, "Typed by Ada");
    server.account = other;
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    expect(visible(page)).toContain("@bea");
    expect(visible(page)).not.toContain("@ada");
    expect(field(page, "displayName").value).toBe("Bea Example");
    expect(await stored()).toMatchObject({ profile: { profileVersion: 1 } });
  });

  it("clears also what was filled in for a missing answer", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    await send(page, "Confirm your age");
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    server.onRead = offline;
    await backToTab();
    await click(button(page, "Clear what I typed"));
    server.onRead = passOn;
    await backToTab();
    expect([field(page, "country").value, field(page, "oldEnough").checked, field(page, "country").getAttribute("aria-invalid")]).toEqual(["", false, null]);
  });

  it("gives nothing that was typed for a profile to the one they joined with later", async () => {
    const page = await open();
    await type(page, "Typed for the first one");
    const old = (await stored()).profile.memberId;
    await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
    await elsewhere({ kind: "join", handle: "ada_again", displayName: "Ada Again", age, consent });
    await backToTab();
    expect((await stored()).profile.memberId).not.toBe(old);
    expect([field(page, "displayName").value, canSave(page), visible(page).includes("@ada_again")]).toEqual(["Ada Again", false, true]);
    expect([said(page), document.activeElement?.textContent]).toEqual([[CLOSED], CLOSED]);
    await type(page, "Ada Once More");
    await send(page);
    expect(said(page)).toEqual(["Saved."]);
  });

  it.each([["the profile", "Your profile"], ["a missing answer", "Confirm your age"]])("says why the page is gone when the profile was closed elsewhere: %s", async (_, form) => {
    const page = await open(async () => { if (form !== "Your profile") await server.world.outdate(server.account!, "age"); });
    await type(page, "Never saved");
    field(page, form === "Your profile" ? "displayName" : "country").focus();
    if (form !== "Your profile") { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
    await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
    await send(page, form);
    expect(visible(page)).toContain("Join with this account to get a profile.");
    expect([said(page), document.activeElement?.textContent]).toEqual([[CLOSED], CLOSED]);
    // Whoever comes back to the tab doesn't read it.
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("says nothing about a closed profile to someone else who has none", async () => {
    const page = await open();
    server.account = await server.world.addAccount();
    await backToTab();
    expect([visible(page).includes("Join with this account to get a profile."), said(page)]).toEqual([true, []]);
    // Nor when they get one on another device.
    await elsewhere({ kind: "join", handle: "bea", displayName: "Bea Example", age, consent });
    await backToTab();
    expect([visible(page).includes("@bea"), said(page)]).toEqual([true, []]);
  });

  const ENDED = "The sign-in ended before we knew if everything you sent was saved. Sign in again to see what is stored.";
  it.each([["the profile", "Your profile"], ["a missing answer", "Confirm your age"]])("says that a change is open when the sign-in ends while it is saved: %s", async (_, form) => {
    const page = await open(async () => { if (form !== "Your profile") await server.world.outdate(server.account!, "age"); });
    if (form === "Your profile") await click(level(page, "everyone"));
    else { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
    server.onSend = async (reply) => { await reply(); server.account = null; throw new TypeError("offline"); };
    await send(page, form);
    expect([visible(page).includes("You're signed out"), said(page), document.activeElement?.textContent]).toEqual([true, [ENDED], ENDED]);
    expect(visible(page)).not.toContain("Ada");
    // Whoever signs in next starts without it.
    Object.assign(server, { onSend: passOn, account: await member("bea", "Bea Example") });
    await sessionChanged();
    server.account = null;
    await sessionChanged();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
  });

  it.each([["the profile", "Your profile"], ["a missing answer", "Confirm your age"]])("says it also when the reply is still on its way, and never after a refusal: %s", async (_, form) => {
    const page = await open(async () => { if (form !== "Your profile") await server.world.outdate(server.account!, "age"); });
    const answered = async () => {
      if (form === "Your profile") await click(level(page, "everyone"));
      else { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
      await send(page, form);
    };
    const who = server.account;
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await answered();
    server.account = null;
    await backToTab();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
    server.account = who;
    server.onSend = () => new Promise(() => {});
    await backToTab();
    await answered();
    server.account = null;
    await backToTab();
    expect(said(page)).toEqual([ENDED]);
  });

  it.each([["the profile", "Your profile"], ["a missing answer", "Confirm your age"]])("knows what became of a change that was refused for someone else, when nobody is signed in by then: %s", async (_, form) => {
    const page = await open(async () => { if (form !== "Your profile") await server.world.outdate(server.account!, "age"); });
    if (form === "Your profile") await click(level(page, "everyone"));
    else { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
    server.onSend = async () => { server.account = null; return refusal("ACCOUNT_CHANGED"); };
    await send(page, form);
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, ["What was last sent from this page was not saved, because the account on this device changed."]]);
  });

  it.each([["the profile", "Your profile"], ["a missing answer", "Confirm your age"]])("doesn't forget a change without an answer when the next one is refused for someone else: %s", async (_, form) => {
    const page = await open(async () => { if (form !== "Your profile") await server.world.outdate(server.account!, "age"); });
    if (form === "Your profile") await click(level(page, "everyone"));
    else { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page, form);
    Object.assign(server, { onSend: async () => { server.account = null; return refusal("ACCOUNT_CHANGED"); }, onRead: passOn });
    await send(page, form);
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, [ENDED]]);
  });

  it("asks a signed-out person to sign in and to come back here", async () => {
    const page = await open();
    server.account = null;
    await sessionChanged();
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/login?next=%2Fpilot%2Fpeople%2Fme");
    expect(visible(page)).not.toContain("@ada");
    expect(said(page)).toEqual([]);
  });

  it("sends someone who has not joined to the join page", async () => {
    server.account = await server.world.addAccount({ restaurant: true });
    const page = await mount(<MyProfilePage />);
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/pilot/people/join");
  });
});
