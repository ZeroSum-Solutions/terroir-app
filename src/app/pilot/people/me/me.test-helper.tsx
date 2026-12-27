import { act } from "react";
import { expect } from "vitest";

import { AUDIENCES, type Audience, type MemberCommand } from "@/domains/pilot/people/port";
import { mount } from "@/test/render";
import { button, field, server } from "../people.test-helper";
import MyProfilePage from "./page";

/** What the tests of the profile page share: a member with a profile, their other devices, and the parts of the page. */
export const age = { oldEnough: true, ruleVersion: "age-1", country: "ES" }, consent = { agreed: true, version: "membership-test-1" };
export type Asked = MemberCommand extends infer C ? C extends MemberCommand ? Omit<C, "version" | "accountId" | "operationKey"> : never : never;
/** Does something outside the page, as another tab or device of the same person would. */
export async function elsewhere(asked: Asked, accountId = server.account!) {
  const answer = await server.world.reader(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), ...asked } as Extract<MemberCommand, { kind: "join" }>);
  expect(answer.ok).toBe(true);
}
export async function member(handle = "ada", displayName = "Ada Example") {
  const account = await server.world.addAccount();
  await elsewhere({ kind: "join", handle, displayName, age, consent }, account);
  return account;
}
export async function open(prepare?: () => Promise<void>) {
  server.account = await member();
  await prepare?.();
  return mount(<MyProfilePage />);
}
export async function stored() {
  const result = await server.world.reader(server.account).read({ view: "me" });
  if (!result.ok || result.value.state !== "joined") throw new Error("Not joined");
  return result.value;
}

export const alertOf = (page: Element) => [...page.querySelectorAll('[role="alert"]')].find((one) => !one.closest("[hidden]"))?.textContent ?? null;
export const statusOf = (page: Element) => [...page.querySelectorAll('[role="status"]')].find((one) => !one.closest("[hidden]"))?.textContent ?? null;
export const level = (page: Element, audience: Audience) => page.querySelector<HTMLInputElement>(`input[value="${audience}"]`)!;
export const type = (page: Element, name: string) => act(async () => {
  const input = field(page, "displayName");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
export const send = (page: Element, label = "Your profile") => act(async () => {
  page.querySelector(`form[aria-label="${label}"]`)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
});
export const reds = (page: Element) => [...page.querySelectorAll('[data-tone="primary"]')].map((one) => one.textContent);
export const picked = (page: Element) => AUDIENCES.filter((audience) => level(page, audience).checked);
export const canSave = (page: Element) => !button(page, "Save my profile").disabled;
/** The network from here on: nothing arrives, or what arrives is done and its answer is lost. */
export const offline = async () => { throw new TypeError("offline"); };
export const losesAnswers = async (reply: () => Promise<Response>) => { await reply(); throw new TypeError("offline"); };
export const passOn = (reply: () => Promise<Response>) => reply();
/** A browser takes the focus from a button that is switched off. jsdom leaves it there, and refuses to take it away. */
export const dropFocus = () => { const away = document.body.appendChild(document.createElement("button")); away.focus(); away.remove(); };
export async function leaves() {
  let left = true;
  await act(async () => { left = window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot" } })); });
  return left;
}

export const AFTER_ALL = "What you sent before was saved after all.";
export const UNKNOWN = "We still don't know if what you sent before that was saved.";
export const READY = "Your changes aren't saved yet. You can save them now.";
export const CLOSED = "Your earlier profile was closed on another page or device. Nothing you changed on it is kept.";
