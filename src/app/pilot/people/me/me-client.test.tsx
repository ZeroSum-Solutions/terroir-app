import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPeopleWorld } from "@/domains/pilot/people/fake";
import { AUDIENCES, PEOPLE_REFUSALS, type Audience } from "@/domains/pilot/people/port";
import { cleanup, click } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, refusal, said, server, sessionChanged, visible, words } from "../people.test-helper";
import {
  AFTER_ALL, age, alertOf, canSave, consent, elsewhere, leaves, level, losesAnswers, member, offline, open, passOn, picked, READY, reds, send, statusOf, stored, type, UNKNOWN,
} from "./me.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

  it("doesn't let a server that did nothing just now deny the save before it", async () => {
    const page = await open();
    await type(page, "Ada Marlow");
    const message = "Terroir can't answer right now, so nothing was saved. Try again in a moment.";
    const busy = async () => Response.json({ code: "PEOPLE_UNAVAILABLE", message }, { status: 503 });
    server.onSend = busy;
    await send(page);
    expect(alertOf(page)).toBe(message);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await send(page);
    server.onSend = busy;
    await send(page);
    expect([alertOf(page), (await stored()).profile.displayName]).toEqual([`${message} ${UNKNOWN}`, "Ada Marlow"]);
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

  it("knows also that the first save arrived while a second that changed nothing was answered", async () => {
    const page = await open();
    await click(level(page, "everyone"));
    let arrives!: () => Promise<Response>;
    server.onSend = async (reply) => { arrives = reply; throw new TypeError("offline"); };
    await send(page);
    await click(button(page, "Undo my changes"));
    const slow = later();
    server.onSend = async (reply) => { const sent = await reply(); await slow.wait; return sent; };
    await send(page);
    await arrives();
    await backToTab();
    await slow.release();
    expect([said(page), picked(page)]).toEqual([[AFTER_ALL, "Saved now: Ada Example, seen by Everyone."], ["everyone"]]);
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

  it("goes on from a refusal whose question was answered elsewhere before this page could ask it", async () => {
    const page = await open();
    await type(page, "Ada of the Cellar ");
    await server.world.outdate(server.account!, "consent");
    server.onRead = offline;
    await send(page);
    const why = PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message;
    expect([said(page), document.activeElement?.textContent]).toEqual([[why], why]);
    await elsewhere({ kind: "set_consent", consent });
    server.onRead = passOn;
    await backToTab();
    expect([said(page), field(page, "displayName").value, canSave(page)]).toEqual([[READY], "Ada of the Cellar ", true]);
    // Undoing them ends it, and so does saving.
    await click(button(page, "Undo my changes"));
    expect(said(page)).toEqual([]);
  });

  it("leaves a space that was just typed where it is when the page is read again", async () => {
    const page = await open();
    await type(page, "Ada Example ");
    await backToTab();
    expect(field(page, "displayName").value).toBe("Ada Example ");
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

  it("keeps the focus where the refusal was when its question is answered on another device", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await type(page, "Ada of the Cellar");
    await send(page);
    const line = document.activeElement;
    expect([line?.textContent, reds(page)]).toEqual([PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message, ["Agree to the terms"]]);
    await elsewhere({ kind: "set_consent", consent });
    await backToTab();
    expect([document.activeElement === line, line?.textContent, reds(page)]).toEqual([true, READY, ["Save my profile"]]);
  });

  it.each([
    ["nothing is left to save", () => elsewhere({ kind: "save_profile", expectedVersion: 1, displayName: "Ada of the Cellar", audience: "followers" })],
    ["another question is open", () => server.world.outdate(server.account!, "age")],
  ])("says no more of a refusal when its question is answered and %s", async (_, then) => {
    const page = await open();
    await type(page, "Ada of the Cellar");
    await server.world.outdate(server.account!, "consent");
    server.onRead = offline;
    await send(page);
    expect(said(page)).toEqual([PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message]);
    await elsewhere({ kind: "set_consent", consent });
    await then();
    server.onRead = passOn;
    expect(document.activeElement?.textContent).toBe(PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    await backToTab();
    expect([said(page), field(page, "displayName").value]).toEqual([[], "Ada of the Cellar"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Your profile");
  });

  it("doesn't take the answer to one question for the answer to the other", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    await server.world.outdate(server.account!, "age");
    await type(page, "Ada of the Cellar");
    server.onRead = offline;
    await send(page);
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual(["You agreed to the member terms.", PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED.message]);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(reds(page)).toEqual(["Confirm my age"]);
  });

  it("reads again once the connection is back also after the question was answered", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await type(page, "Ada of the Cellar");
    await send(page);
    field(page, "agreed").checked = true;
    server.onRead = offline;
    await send(page, "Read the new terms");
    server.onRead = passOn;
    await server.world.outdate(server.account!, "age");
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(reds(page)).toEqual(["Confirm my age"]);
  });

  it.each([
    ["was given while the save was on its way", true, READY], ["was taken back since", false, PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message],
  ])("knows of a refusal that its question %s", async (_, during, line) => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    const slow = later();
    const agree = async () => {
      server.onSend = passOn;
      server.onRead = offline;
      field(page, "agreed").checked = true;
      await send(page, "Read the new terms");
    };
    if (!during) { await agree(); await elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } }); }
    server.onSend = async (reply) => { const done = await reply(); await slow.wait; return done; };
    await type(page, "Ada of the Cellar");
    await send(page);
    if (during) await agree();
    await slow.release();
    expect(said(page).at(-1)).toBe(line);
  });

  it.each([["is on the page", false], ["was just refused here", true]])("says that an answer is stored when another device gave it while its question %s", async (_, refused) => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    act(() => field(page, "country").focus());
    await elsewhere({ kind: "confirm_age", age });
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    if (refused) {
      field(page, "country").value = "ES";
      field(page, "oldEnough").checked = true;
      await send(page, "Confirm your age");
    } else await backToTab();
    // The focus stays on the page, near where it was.
    expect([said(page), document.activeElement?.contains(field(page, "displayName"))]).toEqual([["Your age is confirmed."], true]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("only says so when nothing had the focus, which would scroll the page away", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    await elsewhere({ kind: "confirm_age", age });
    await backToTab();
    expect([said(page), document.activeElement]).toEqual([["Your age is confirmed."], document.body]);
    // The question comes back, and the line about its answer goes.
    await server.world.outdate(server.account!, "age");
    await backToTab();
    expect([said(page), reds(page)]).toEqual([[], ["Confirm my age"]]);
  });

  it.each([[false, READY], [true, PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message]])("knows it also when the page was read before the refusal arrives, unless it asks again: %s", async (again, line) => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    const slow = later();
    server.onSend = async (reply) => { const done = await reply(); await slow.wait; return done; };
    await type(page, "Ada of the Cellar");
    await send(page);
    server.onSend = passOn;
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    if (again) { await server.world.outdate(server.account!, "consent"); await backToTab(); }
    server.onRead = offline;
    await slow.release();
    expect(said(page).at(-1)).toBe(line);
  });

  it("asks for an answer again when a read says so after it was given here", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    field(page, "agreed").checked = true;
    server.onRead = offline;
    await send(page, "Read the new terms");
    server.onRead = passOn;
    for (const what of ["age", "consent"] as const) await server.world.outdate(server.account!, what);
    await backToTab();
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    server.onRead = offline;
    await send(page, "Confirm your age");
    expect(reds(page)).toEqual(["Agree to the terms"]);
  });

  it("gives the button the focus back when the answer is refused", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    const slow = later();
    server.onSend = async () => { await slow.wait; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); };
    field(page, "agreed").checked = true;
    const press = button(page, "Agree to the terms");
    act(() => press.focus());
    await send(page, "Read the new terms");
    // A browser takes the focus from a button that is switched off, and happy-dom doesn't.
    const elsewhereOnPage = document.body.appendChild(document.createElement("button"));
    act(() => { elsewhereOnPage.focus(); elsewhereOnPage.remove(); });
    expect(document.activeElement).toBe(document.body);
    await slow.release();
    expect(document.activeElement).toBe(press);
  });

  it("keeps the focus in the form when another device stores what was chosen", async () => {
    const page = await open();
    await click(level(page, "only_me"));
    act(() => button(page, "Undo my changes").focus());
    await elsewhere({ kind: "save_profile", expectedVersion: 1, displayName: "Ada Example", audience: "only_me" });
    await backToTab();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Your profile");
  });

  it("doesn't call changes unsaved while it doesn't know that, also after the answer", async () => {
    const page = await open();
    await type(page, "Ada of the Cellar");
    server.onSend = offline;
    await send(page);
    const lost = said(page);
    await server.world.outdate(server.account!, "consent");
    server.onSend = passOn;
    await send(page);
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message} ${UNKNOWN}`]);
    await elsewhere({ kind: "set_consent", consent });
    await backToTab();
    expect([lost.length, said(page)]).toEqual([1, ["You agreed to the member terms.", ...lost]]);
  });

  it("takes the refusal away once its answer is given, and keeps the changes", async () => {
    const page = await open();
    await server.world.outdate(server.account!, "consent");
    await type(page, "Ada of the Cellar");
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    field(page, "agreed").checked = true;
    server.onRead = offline;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual(["You agreed to the member terms.", READY]);
    server.onRead = passOn;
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
