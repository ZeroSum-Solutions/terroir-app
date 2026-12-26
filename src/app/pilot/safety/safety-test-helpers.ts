import { act } from "react";
import { vi } from "vitest";

import { FakeSafety } from "@/domains/pilot/safety/fake";
import type { SafetyRequest } from "@/domains/pilot/safety/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the public member id of each. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const post = { kind: "post" as const, id: uuid(700) };

type Answer = Response | "lost" | "saved but lost";

/** `POST /api/pilot/safety`, answered by the in-memory port for the person who is signed in. `next` answers one request another way. */
export function pretendSafety(signedIn: string | null = bo) {
  let ids = 9000;
  const safety = new FakeSafety(() => Date.parse("2026-12-26T12:00:00Z"), () => uuid(++ids));
  for (const [accountId, handle] of [[ana, "ana_test"], [bo, "bo_test"]]) safety.join({ accountId, memberId: member(accountId), handle, displayName: handle });
  safety.put({ ...post, writer: member(ana), text: "First words" });
  const server = { safety, signedIn, sent: [] as SafetyRequest[], next: [] as (Answer | Promise<Answer>)[] };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(init.body as string) as SafetyRequest;
    server.sent.push(request);
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const answer = await safety.as(server.signedIn).run(request);
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answer.ok ? Response.json(answer.value)
      : Response.json({ code: answer.refusal, message: "From the server." }, { status: SAFETY_REFUSALS[answer.refusal].status });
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

export async function type(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
