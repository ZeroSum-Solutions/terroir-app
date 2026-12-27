import { act } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import type { Decision, ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { ana, bo, button, member, post, pretendSafety, run, settle, testAddress, type, uuid } from "../safety-test-helpers";
import { Desk } from "./desk";

/** For the tests that decide: a moderator, a reported post and a reported club, and the desk as a person uses it. */
export const mod = uuid(3);
export const club = { kind: "club" as const, id: uuid(710) };
export let server: ReturnType<typeof pretendSafety>;
/** How far this clock is ahead of the real one. */
let ahead = 0;
/** Long enough for a press to be no part of a double tap. */
export const later = () => { ahead += 500; };

export function decideTests() {
  beforeEach(async () => {
    ahead = 0;
    const real = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
    server = pretendSafety(mod);
    server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
    server.safety.moderators.add(mod);
    server.safety.put({ ...club, writer: member(ana), text: "Our club" });
    for (const item of [post, club]) await run(server.safety, bo, { kind: "report", item, reason: "hate", note: null });
  });
  afterEach(async () => {
    await cleanup();
    window.dispatchEvent(new Event("terroir:session-changed"));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export async function open(item: ReportedItem = post) {
  testAddress.where = `kind=${item.kind}&id=${item.id}`;
  const page = await mount(<Desk />);
  await settle();
  return page;
}
export const why = () => document.querySelector("textarea")!;
export const choices = () => [...document.querySelectorAll("fieldset")][0].querySelectorAll("label");
export const choose = (label: string) => click([...document.querySelectorAll("label")].find((one) => one.textContent === label)!.querySelector("input")!);
export const rule = (value: string) => act(async () => {
  const select = document.querySelector("select")!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
export const save = async () => {
  await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
};
export const justBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
export const comeBack = async () => { await justBack(); later(); };
export const press = async (label: string) => { await click(button(label)); await settle(); };
/** What another moderator decides in the meantime. */
export async function elsewhere(decision: Decision, item: ReportedItem = post) {
  const read = await server.safety.as(mod).read({ view: "case", item });
  if (!read.ok) throw new Error(read.refusal);
  await run(server.safety, mod, { kind: "decide", item, decision, note: "First.", seen: read.value.seen });
}
/** Fifty-five more people report the post, which is more than one page. */
export async function manyReports() {
  for (let n = 10; n < 65; n += 1) {
    server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
    await run(server.safety, uuid(n), { kind: "report", item: post, reason: "threat", note: `Note ${n}` });
  }
}
export const rulings = async () => {
  const read = await server.safety.as(mod).read({ view: "case", item: post });
  return read.ok ? read.value.decisions.map(({ action }) => action) : [];
};
export const labels = () => [...choices()].map((label) => label.textContent);
export const heading = () => document.querySelector("h2");
export const slowDown = () => Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 });
/** About decisions whose case was left. */
export const news = () => [...document.querySelectorAll('[role="alert"] > p')].map((one) => (one.textContent ?? "").replace(/[\u2068\u2069]/g, ""));
export const decisions = () => server.sent.map(({ command }) => (command.kind === "decide" ? command : null));
export const chosen = () => document.querySelectorAll("input:checked").length;
export const warn = async (note = "Be kind.") => {
  await choose("Warn the person");
  await rule("hate");
  await type(why(), note);
};
export async function goTo(item: ReportedItem | null) {
  await act(async () => testAddress.go(item ? `kind=${item.kind}&id=${item.id}` : ""));
  await settle();
}
