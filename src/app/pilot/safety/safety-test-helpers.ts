import { act, useEffect, useState } from "react";
import { onTestFinished, vi } from "vitest";

import { FakeSafety } from "@/domains/pilot/safety/fake";
import { SAFETY_REFUSALS, type SafetyAnswer, type SafetyCommand, type SafetyQuery, type SafetyRequest } from "@/domains/pilot/safety/port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the public member id of each. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const post = { kind: "post" as const, id: uuid(700) };

/** `null`: the port answers after all. */
type Answer = Response | "lost" | "saved but lost" | null;

const answered = (answer: SafetyAnswer<unknown>, body: (value: unknown) => unknown = (value) => value) => (answer.ok ? Response.json(body(answer.value))
  : Response.json({ code: answer.refusal, message: "From the server." }, { status: SAFETY_REFUSALS[answer.refusal].status }));

/**
 * The account and Safety routes, answered by the in-memory port for the person who is signed in; null is nobody. `next`
 * answers one command another way, and `nextRead` one Safety read; a function there runs just before that read.
 */
export function pretendSafety(signedIn: string | null = bo) {
  let ids = 9000;
  const time = { now: Date.parse("2026-12-26T12:00:00Z") };
  // The page tells "today" by its own clock, so that one stands at the same day, whenever the test runs.
  vi.setSystemTime(time.now);
  onTestFinished(() => { vi.useRealTimers(); });
  const safety = new FakeSafety(() => time.now, () => uuid(++ids));
  for (const [accountId, handle] of [[ana, "ana_test"], [bo, "bo_test"]]) safety.join({ accountId, memberId: member(accountId), handle, displayName: handle });
  safety.put({ ...post, writer: member(ana), text: "First words" });
  const server = { safety, time, signedIn, /** What the account route answers in place of who is signed in. */ account: null as Response | Promise<Response | null> | null, sent: [] as SafetyRequest[], next: [] as (Answer | Promise<Answer>)[], reads: [] as string[], nextRead: [] as (Response | undefined | Promise<undefined> | (() => Promise<undefined>))[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const account = url === "/api/pilot/account" ? await server.account : null;
    if (account) return account;
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (init.method === undefined) {
      const { kind, id, ...rest } = Object.fromEntries(new URL(url, "http://test").searchParams);
      const asked = { ...rest, ...(kind ? { item: { kind, id } } : {}) } as SafetyQuery;
      server.reads = [...server.reads, asked.view];
      const given = server.nextRead.shift();
      const other = await (typeof given === "function" ? given() : given);
      if (other) return other;
      return answered(await safety.as(server.signedIn).read(asked), (body) => ({ version: 1, accountId: server.signedIn, view: asked.view, body }));
    }
    const request = JSON.parse(init.body as string) as SafetyRequest;
    server.sent.push(request);
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const answer = await safety.as(server.signedIn).run(request);
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answered(answer);
  }));
  return server;
}

/** The button whose words, or whose name for a screen reader, start like this. */
export function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent ?? "").startsWith(name));
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
export const dialog = () => document.querySelector("dialog");
export const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;

/** A finger's or a mouse's press, which `click` of the test tools is not: that one counts as a keyboard's. */
export const tap = (target: Element) => act(async () => {
  target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
});

/** Whether somebody who holds a question or a form that is not sent can stop this link, which leaves the page. */
export async function canBeStopped(link: Element | null | undefined) {
  const stop = vi.fn((event: Event) => event.preventDefault()), press = new MouseEvent("click", { bubbles: true, cancelable: true });
  window.addEventListener("terroir:workspace-navigation", stop);
  await act(async () => { link?.dispatchEvent(press); });
  window.removeEventListener("terroir:workspace-navigation", stop);
  return stop.mock.calls.length === 1 && press.defaultPrevented;
}

export async function type(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Sends commands as one person, past the screen. */
export async function run(safety: FakeSafety, accountId: string, ...commands: SafetyCommand[]) {
  for (const command of commands) {
    const answer = await safety.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    if (!answer.ok) throw new Error(answer.refusal);
  }
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

/** Where a page starts, and the way to another place, for tests that put `useTestAddress` in place of `useSearchParams`. */
export const testAddress = { where: "", go: (where: string): void => void where };
export function useTestAddress() {
  const [where, setWhere] = useState(testAddress.where);
  useEffect(() => { testAddress.go = setWhere; }, []);
  return new URLSearchParams(where);
}
