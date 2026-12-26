import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPeopleWorld } from "@/domains/pilot/people/fake";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, refusal, said, server, sessionChanged, visible } from "../people.test-helper";
import {
  age, alertOf, canSave, CLOSED, consent, elsewhere, level, losesAnswers, member, offline, open, passOn, send, stored, type, UNKNOWN,
} from "./me.test-helper";
import MyProfilePage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

  it("keeps the focus in the page when the connection comes back and takes the button away that had it", async () => {
    const content = document.body.appendChild(Object.assign(document.createElement("div"), { id: "pilot-content", tabIndex: -1 }));
    const page = await open();
    for (const [before, during, after] of [[null, "Try again", content], [null, null, document.body], ["displayName", "Clear what I typed", "displayName"]] as const) {
      act(() => { if (before) field(page, before).focus(); else (document.activeElement as HTMLElement).blur(); });
      server.onRead = offline;
      await backToTab();
      act(() => { if (during) button(page, during).focus(); });
      server.onRead = passOn;
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect(document.activeElement).toBe(typeof after === "string" ? field(page, after) : after);
    }
    content.remove();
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

  it("shows the new profile, and not what was last saved in the one before it", async () => {
    const page = await open();
    for (const name of ["Old One", "Old Two"]) { await type(page, name); await send(page); }
    await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
    await elsewhere({ kind: "join", handle: "ada_again", displayName: "Ada Again", age, consent });
    await backToTab();
    expect([field(page, "displayName").value, visible(page).includes("@ada_again")]).toEqual(["Ada Again", true]);
  });

  it("leaves the next person alone when the reply to someone before them comes late", async () => {
    const page = await open();
    await type(page, "Typed by Ada");
    const slow = later();
    server.onSend = async () => { await slow.wait; return refusal("ACCOUNT_CHANGED"); };
    await send(page);
    server.account = await member("bea", "Bea Example");
    await sessionChanged();
    await type(page, "Bea is typing");
    await slow.release();
    expect([field(page, "displayName").value, said(page)]).toEqual(["Bea is typing", []]);
  });

  it("doesn't forget an answer without a reply when its question comes back as another one", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    server.onSend = offline;
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    await elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } });
    await backToTab();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    field(page, "agreed").checked = true;
    await send(page, "Agree to the terms again");
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`]);
    server.account = null;
    await backToTab();
    expect(said(page)[0]).toMatch(/^The sign-in ended before we knew/u);
  });

  it("doesn't forget it either when the other question was asked and answered in between", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    server.onSend = offline;
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    await server.world.outdate(server.account!, "age");
    await backToTab();
    const confirm = async () => { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; await send(page, "Confirm your age"); };
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await confirm();
    const refused = `${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`;
    expect(said(page)).toEqual([refused]);
    server.onSend = passOn;
    await confirm();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual([refused]);
  });

  it("keeps nothing of a refused answer when the open one to the other question is settled", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    server.onSend = offline;
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    await server.world.outdate(server.account!, "age");
    await backToTab();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    act(() => (document.activeElement as HTMLElement).blur());
    // Another device gives both answers. The one to the age didn't come from here, so its line leaves the focus alone.
    await elsewhere({ kind: "confirm_age", age });
    await backToTab();
    // The question that comes back still has its words, because nobody knows yet what became of its answer.
    expect([said(page), document.activeElement]).toEqual([["Your age is confirmed.", expect.stringContaining("we don't know if this was saved")], document.body]);
    await elsewhere({ kind: "set_consent", consent });
    await backToTab();
    server.account = null;
    await backToTab();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
  });

  it("says no more that a question is answered once it is asked again behind another one, or once the profile is gone", async () => {
    const page = await open(() => server.world.outdate(server.account!, "consent"));
    field(page, "agreed").checked = true;
    await send(page, "Read the new terms");
    expect(said(page)).toEqual(["You agreed to the member terms."]);
    await elsewhere({ kind: "set_consent", consent: { ...consent, agreed: false } });
    await server.world.outdate(server.account!, "age");
    await backToTab();
    expect([said(page), visible(page).includes("You also took back your agreement")]).toEqual([[], true]);
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    expect(said(page)).toEqual(["Your age is confirmed."]);
    await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
    await backToTab();
    expect(said(page)).toEqual([CLOSED]);
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("gives the focus back to the field the person went on to when an answer comes while the page is checked", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    const answer = later(), check = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    act(() => field(page, "displayName").focus());
    server.onRead = async (reply) => { await check.wait; return reply(); };
    await backToTab();
    // A browser takes the focus from a part that is hidden.
    act(() => (document.activeElement as HTMLElement).blur());
    await answer.release();
    await check.release();
    expect([said(page), document.activeElement === field(page, "displayName")]).toEqual([["Your age is confirmed."], true]);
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

  const change = async (page: Element, form: string) => {
    if (form === "Your profile") await click(level(page, "only_me"));
    else { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; }
    await send(page, form);
  };
  it.each([["Your profile", "Confirm your age"], ["Confirm your age", "Your profile"]])("doesn't forget what the other form sent either: %s, then %s", async (first, second) => {
    for (const [reply, next] of [["lost", "nobody"], ["lost", "someone else"], ["on its way", "nobody"], ["on its way", "someone else"]] as const) {
      const page = await open(() => server.world.outdate(server.account!, "age"));
      Object.assign(server, { onSend: reply === "lost" ? losesAnswers : () => new Promise(() => {}), onRead: offline });
      await change(page, first);
      const bea = next === "nobody" ? null : await member("bea", "Bea Example");
      Object.assign(server, { onSend: async () => { server.account = bea; return refusal("ACCOUNT_CHANGED"); }, onRead: passOn });
      await change(page, second);
      expect(said(page), `${reply}, ${next}`).toEqual([bea === null ? ENDED : `${PEOPLE_REFUSALS.ACCOUNT_CHANGED.message} ${UNKNOWN}`]);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("doesn't forget one that was sent while the refused one was on its way", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    const slow = later();
    server.onSend = async () => { await slow.wait; server.account = null; return refusal("ACCOUNT_CHANGED"); };
    await change(page, "Your profile");
    server.onSend = () => new Promise(() => {});
    await change(page, "Confirm your age");
    await slow.release();
    expect(said(page)).toEqual([ENDED]);
  });

  it("tells nobody about someone else's open change when an account that is turned off was here in between", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await change(page, "Your profile");
    server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    await sessionChanged();
    Object.assign(server, { onRead: passOn, account: null });
    await sessionChanged();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, []]);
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
