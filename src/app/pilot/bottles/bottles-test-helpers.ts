import { act } from "react";
import { vi } from "vitest";

import { createFakeBottles, type NewBottles } from "@/domains/pilot/bottles/fake";
import { BOTTLES_REFUSALS, type BottleCommand, type BottleRequest, type BottlesAnswer, type BottlesQuery } from "@/domains/pilot/bottles/port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Two accounts. The actor of each has the number 100 more. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const actorOf = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const HOME = { locationId: uuid(20), path: ["Home"] };
export const CELLAR = { locationId: uuid(21), path: ["Home", "Basement"] };
export const RACK = { unitId: uuid(22), unitName: "Hall rack", slotName: "Row 2, column 4" };
export const TINTO: NewBottles = { wine: { producerName: "Casa Verde", wineName: "Tinto", vintageKind: "year", vintageYear: 2016 }, place: HOME };

/** The account and Bottles routes, answered by the in-memory port for the person who is signed in; null is nobody. `next` answers one read another way. */
export function pretendBottles(signedIn: string | null = ana) {
  const clock = { time: Date.UTC(2025, 4, 1, 12) };
  const bottles = createFakeBottles({ accounts: [ana, bo].map((accountId) => ({ accountId, actorId: actorOf(accountId) })), now: () => clock.time });
  const server = { bottles, clock, signedIn, reads: [] as string[], next: [] as (Response | "lost" | Promise<Response | null> | null)[], sent: [] as BottleRequest[], nextSent: [] as (Response | "lost" | "saved but lost")[], run };
  /** Does something as one person, a day later. */
  async function run(accountId: string, command: BottleCommand) {
    clock.time += 86_400_000;
    const answer = await bottles.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value;
  }
  const refused = (answer: Extract<BottlesAnswer<never>, { ok: false }>) =>
    Response.json({ code: answer.refusal, message: "From the server." }, { status: BOTTLES_REFUSALS[answer.refusal].status });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (init.method === "POST") {
      const request = JSON.parse(init.body as string) as BottleRequest;
      server.sent = [...server.sent, request];
      const other = server.nextSent.shift();
      if (other === "lost") throw new TypeError("Failed to fetch");
      if (other instanceof Response) return other;
      const answer = await bottles.as(server.signedIn).run(request);
      if (other === "saved but lost") throw new TypeError("Failed to fetch");
      return answer.ok ? Response.json(answer.value) : refused(answer);
    }
    server.reads = [...server.reads, url];
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other) return other;
    const query = Object.fromEntries(new URL(url, "http://test").searchParams) as BottlesQuery;
    const answer = await bottles.as(server.signedIn).read(query);
    return answer.ok ? Response.json({ version: 1, accountId: server.signedIn, view: query.view, body: answer.value })
      : refused(answer);
  }));
  return server;
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let turn = 0; turn < 4; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}
