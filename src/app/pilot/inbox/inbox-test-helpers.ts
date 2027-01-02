import { act } from "react";
import { vi } from "vitest";

import { createInboxWorld, type InboxWorld, type Joined } from "@/domains/pilot/inbox/fake";
import type { SafetyRequest } from "@/domains/pilot/safety/port";
import { INBOX_REFUSALS, type InboxAnswer, type InboxCommand, type InboxQuery, type InboxRequest, type InboxResult } from "@/domains/pilot/inbox/port";

/** `null`: the port answers after all. */
type Other = Response | "lost" | "saved but lost" | null;
type Command<K extends InboxCommand["kind"]> = Extract<InboxCommand, { kind: K }>;

const answered = (answer: InboxAnswer<unknown>) => (answer.ok ? Response.json(answer.value)
  : Response.json({ code: answer.refusal, message: "From the server." }, { status: INBOX_REFUSALS[answer.refusal].status }));

/**
 * The account and Inbox routes, answered by the in-memory port for the person who is signed in; null is nobody. `next` answers
 * one command another way, and `nextRead` one read. Bo is signed in, and Ana is somebody they don't follow. A report, a block or a
 * mute is only noted in `safety`, with an answer that says it was done.
 */
export async function pretendInbox() {
  // Each thing is a second later than the one before, as people are.
  let clock = Date.parse("2026-12-26T12:00:00Z");
  const world = createInboxWorld(() => (clock += 1000));
  const [ana, bo] = [await world.join({ handle: "ana_test", displayName: "Ana" }), await world.join({ handle: "bo_test", displayName: "Bo" })];
  const server = {
    world, ana, bo, signedIn: bo.accountId as string | null, sent: [] as InboxRequest[], reads: [] as string[], safety: [] as SafetyRequest["command"][],
    next: [] as (Other | Promise<Other>)[], nextRead: [] as (Response | null | Promise<Response | null>)[],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (url === "/api/pilot/safety") {
      const { operationKey, command } = JSON.parse(init.body as string) as SafetyRequest;
      server.safety = [...server.safety, command];
      return Response.json({ version: 1, operationKey, replayed: false, outcome: "done", kind: command.kind, ..."item" in command ? { item: command.item, reportId: crypto.randomUUID() } : { memberId: command.memberId } });
    }
    if (init.method === undefined) {
      const asked = Object.fromEntries(new URL(url, "http://test").searchParams) as InboxQuery;
      server.reads = [...server.reads, asked.view];
      return await server.nextRead.shift() ?? answered(await world.reader(server.signedIn).read(asked));
    }
    const request = JSON.parse(init.body as string) as InboxRequest;
    server.sent = [...server.sent, request];
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const answer = await world.reader(server.signedIn).run(request);
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answered(answer);
  }));
  return server;
}
export type PretendInbox = Awaited<ReturnType<typeof pretendInbox>>;

/** Sends one command as one person, past the screen. */
export async function run<K extends InboxCommand["kind"]>(world: InboxWorld, { accountId }: Joined, command: Command<K>): Promise<Extract<InboxResult, { kind: K }>> {
  const answer = await world.reader(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value as Extract<InboxResult, { kind: K }>;
}
export const write = (world: InboxWorld, from: Joined, to: Joined, text: string, more: Partial<Command<"send">> = {}) =>
  run(world, from, { kind: "send", to: { kind: "member", memberId: to.memberId, from: from.memberId }, text, wine: null, photos: [], ...more });

/** One press on a button of the sheet that is open. */
export async function pressInSheet(words: string) {
  const found = [...document.querySelectorAll<HTMLElement>("dialog[open] button")].find((one) => one.textContent === words);
  if (!found) throw new Error(`No button "${words}" in a sheet`);
  await act(async () => found.click());
  await settle();
}
/** Sends the report on the open sheet, and leaves its answer to the test. */
export async function sendReportSlowly() {
  const answers = vi.mocked(fetch).getMockImplementation()!;
  let arrive = () => {};
  const isHere = new Promise<void>((done) => { arrive = done; });
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === "/api/pilot/safety") await isHere;
    return answers(url, init);
  });
  await act(async () => document.querySelector<HTMLElement>("dialog[open] input[type=radio]")!.click());
  await pressInSheet("Send report");
  return async () => { arrive(); await settle(); };
}
/** A few presses of Escape, one after the other: the browser closes the sheet then, whatever the page says. */
export async function escapeForSure() {
  await act(async () => document.querySelector<HTMLDialogElement>("dialog[open]")!.close());
  await settle();
}
/** Types into a field, as a person does. */
export async function typeInto(field: HTMLTextAreaElement | HTMLInputElement | null, words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, words);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** The button whose words, or whose name for a screen reader, start like this. */
export function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent ?? "").startsWith(name));
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
export const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
export const statusText = () => document.querySelector('[role="status"]')?.textContent ?? null;

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

/** Gives each tab a place as a screen would that has room for so many letters on a line, and none while the page is hidden. Each row of tabs starts on a line of its own. */
export function drawTabs(letters: number) {
  const placeOf = (tab: Element | null) => {
    let [left, line] = [0, 0], row: Element | null = null;
    if (tab?.closest("[hidden]")) return { left, line };
    for (const one of document.querySelectorAll("nav a")) {
      const width = one.textContent!.length;
      if (left + width > letters || (row !== null && row !== one.parentElement)) [left, line] = [0, line + 1];
      if (one === tab) break;
      row = one.parentElement;
      left += width;
    }
    return { left, line };
  };
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return placeOf(this).left; });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return placeOf(this).line * 48; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.querySelector("nav") && !this.closest("[hidden]") ? (placeOf(null).line + 1) * 48 : 0; });
}
