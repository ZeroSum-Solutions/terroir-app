import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AUDIENCES, PEOPLE_REFUSALS, type Audience, type MemberCommand } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, server, sessionChanged, visible, words } from "../people.test-helper";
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
async function member(handle = "ada") {
  const account = await server.world.addAccount();
  await elsewhere({ kind: "join", handle, displayName: "Ada Example", age, consent }, account);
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
async function leaves() {
  let left = true;
  await act(async () => { left = window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot" } })); });
  return left;
}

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
    await answer.release();
    expect(statusOf(page)).toBe("Saved.");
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
    field(page, "country").value = "PT";
    field(page, "oldEnough").checked = true;
    await send(page, "Confirm your age");
    expect(statusOf(page)).toBe("Your age is confirmed.");
    expect(document.activeElement?.textContent).toBe("Your age is confirmed.");
    expect(reds(page)).toEqual(["Agree to the terms"]);
    expect(visible(page)).toContain("The member terms changed after you agreed.");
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
    field(page, "agreed").checked = true;
    await send(page, "Agree to the terms again");
    expect(await stored()).toMatchObject({ consent: "given" });
    expect(statusOf(page)).toMatch(/Others can see what you shared again/);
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
    expect(field(page, "displayName").value).toBe("Typed and not saved");
  });

  it("starts over for someone else, and saves nothing for them", async () => {
    const page = await open();
    const other = await member("bea");
    await type(page, "Typed by Ada");
    server.account = other;
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    expect(visible(page)).toContain("@bea");
    expect(visible(page)).not.toContain("@ada");
    expect(field(page, "displayName").value).toBe("Ada Example");
    expect(await stored()).toMatchObject({ profile: { profileVersion: 1 } });
  });

  it("asks a signed-out person to sign in and to come back here", async () => {
    const page = await open();
    server.account = null;
    await sessionChanged();
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/login?next=%2Fpilot%2Fpeople%2Fme");
    expect(visible(page)).not.toContain("@ada");
  });

  it("sends someone who has not joined to the join page", async () => {
    server.account = await server.world.addAccount({ restaurant: true });
    const page = await mount(<MyProfilePage />);
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/pilot/people/join");
  });
});
