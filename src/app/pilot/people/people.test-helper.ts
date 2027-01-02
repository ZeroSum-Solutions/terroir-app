import { act } from "react";
import { beforeEach, vi } from "vitest";

import { createPeopleWorld, type PeopleWorld } from "@/domains/pilot/people/fake";
import { isPeopleRefusal, PEOPLE_REFUSALS, peopleCommandSchema, peopleQuerySchema, type Audience, type MemberCommand, type PeopleCommand, type PeopleRefusalCode, type PeopleResult } from "@/domains/pilot/people/port";

/**
 * A pretend server for the People screens. It checks each request with the port's schemas and answers from the fake, so a
 * screen test meets the port's own rules. A test changes `server` to sign someone in or to spoil an answer.
 */
type Reply = () => Promise<Response>;
const passOn = (reply: Reply) => reply();
export const server = {
  world: null as unknown as PeopleWorld,
  /** Who is signed in, by the shared cookie. */
  account: null as string | null,
  /** The email that the account page and the join page read for them. Null when that read fails. */
  email: "ada@example.test" as string | null,
  /** What another lane's route answers about them, for the copy of their data. */
  lane: null as unknown as (query: URLSearchParams, lane: string) => object,
  /** Every command that arrived, in order. */
  sent: [] as PeopleCommand[],
  /** What the network does with a read and with a command. Both get the server's real answer to pass on, delay or lose. */
  onRead: passOn as (reply: Reply) => Promise<Response>,
  onSend: passOn as (reply: Reply) => Promise<Response>,
};

export function refusal(code: PeopleRefusalCode): Response {
  const { status, message } = PEOPLE_REFUSALS[code];
  return Response.json({ code, message }, { status });
}
const answer = (result: PeopleResult<unknown, string>) =>
  result.ok ? Response.json(result.value) : isPeopleRefusal(result.code) ? refusal(result.code) : Response.json({}, { status: 500 });

async function read(url: URL): Promise<Response> {
  const query = peopleQuerySchema.parse(Object.fromEntries(url.searchParams)) as { view: "me" };
  const result = await server.world.reader(server.account).read(query);
  // The route answers an account that has not joined as it answers a visitor.
  return answer(url.searchParams.get("view") === "person" && !result.ok && result.code === "PEOPLE_NOT_JOINED" ? await server.world.reader(null).read(query) : result);
}
async function run(command: PeopleCommand): Promise<Response> {
  if (command.kind !== "create_account") return answer(await server.world.reader(server.account).run(command as Extract<PeopleCommand, { kind: "join" }>));
  return server.account === null ? answer(await server.world.door().createAccount(command)) : refusal("PEOPLE_ALREADY_SIGNED_IN");
}

/** The routes of the other lanes that the copy of somebody's data reads. */
const LANES = ["inbox", "market", "feed", "reviews", "clubs/events"];
/** Somebody who wrote nothing and lists no bottle. */
const nothing = (_query: URLSearchParams, lane: string) => lane === "inbox" ? { messages: [], next: null } : { body: { rows: [], next: null } };
const answerOf = async (lane: string, query: URLSearchParams) => server.account === null ? refusal("SETUP_AUTH_REQUIRED")
  : Response.json({ version: 1, accountId: server.account, view: query.get("view"), ...server.lane(query, lane) });

/** Call it once at the top of a test file. */
export function installPeopleServer(): void {
  beforeEach(() => {
    Object.assign(server, { world: createPeopleWorld(), account: null, email: "ada@example.test", lane: nothing, sent: [], onRead: passOn, onSend: passOn });
    sessionStorage.clear();
    // The page still knows whose it was in the test before. Without this, the first read here would count as a change of person.
    window.dispatchEvent(new Event("terroir:session-changed"));
    vi.stubGlobal("fetch", vi.fn(async (address: string, init?: RequestInit) => {
      const url = new URL(address, "http://local.test");
      if (url.pathname === "/api/pilot/account") return server.account && server.email
        ? Response.json({ accountId: server.account, email: server.email }) : Response.json({}, { status: server.account ? 503 : 401 });
      const lane = LANES.find((one) => url.pathname === `/api/pilot/${one}`);
      if (lane && init?.method !== "POST") return server.onRead(() => answerOf(lane, url.searchParams));
      if (url.pathname !== "/api/pilot/people") throw new Error(`Not a People request: ${address}`);
      if (init?.method !== "POST") return server.onRead(() => read(url));
      const command = peopleCommandSchema.parse(JSON.parse(String(init.body)));
      server.sent = [...server.sent, command];
      // Ends as a real request does when the page gives up on it.
      return Promise.race([server.onSend(() => run(command)), new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)))]);
    }));
  });
}

/** What a person can read: hidden parts and the long country list are left out. */
export function visible(container: Element): string {
  const copy = container.cloneNode(true) as Element;
  for (const part of copy.querySelectorAll("[hidden], option")) part.remove();
  return copy.textContent ?? "";
}
export const button = (container: Element, name: string) =>
  [...container.querySelectorAll("button")].find((one) => one.textContent === name && !one.closest("[hidden]"))!;
/** Fills in what is on screen: a value is typed or chosen, true and false tick a box or leave it. */
export function fill(container: Element, values: Record<string, string | boolean>): void {
  for (const [name, value] of Object.entries(values)) {
    const input = field(container, name);
    if (!input) continue;
    if (typeof value === "boolean") input.checked = value; else input.value = value;
  }
}
/** Submits the form on screen, `times` over in the same moment. */
export const send = (container: Element, times = 1) => act(async () => {
  for (let press = 0; press < times; press += 1) container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
});
/** What is said on the page now, by an alert or a status line. */
export const said = (container: Element) => [...container.querySelectorAll('[role="alert"], [role="status"]')].filter((one) => one.textContent && !one.closest("[hidden]")).map((one) => one.textContent);
export const field = (container: Element, name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
/** The words a field points to: its hint and its problem. */
export const words = (container: Element, name: string) =>
  (field(container, name).getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
/** Someone looks at another tab, or puts the phone away. */
export const leaveTab = () => act(async () => {
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockRestore();
});
/** Someone comes back to the tab, and another tab may have changed who is signed in. */
export const backToTab = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
export const sessionChanged = () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
/** An answer that waits until the test lets it go. */
export function later() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, release: () => act(async () => open()) };
}

type Asked = MemberCommand extends infer C ? C extends MemberCommand ? Omit<C, "version" | "accountId" | "operationKey"> : never : never;
export type Member = { account: string; memberId: string };
/** Does something as `account`, outside the page. */
export async function as(account: string, asked: Asked) {
  const answer = await server.world.reader(account).run({ version: 1, accountId: account, operationKey: crypto.randomUUID(), ...asked } as Extract<MemberCommand, { kind: "join" }>);
  if (!answer.ok) throw new Error(answer.code);
  return answer.value;
}
export async function member(handle: string, displayName: string, audience: Audience = "followers"): Promise<Member> {
  const account = await server.world.addAccount({ email: `${handle}@example.test` });
  const { profile } = await as(account, { kind: "join", handle, displayName, age: { oldEnough: true, ruleVersion: "age-1", country: "ES" }, consent: { agreed: true, version: "membership-test-1" } });
  if (audience !== "followers") await as(account, { kind: "save_profile", expectedVersion: 1, displayName, audience });
  return { account, memberId: profile.memberId };
}
export const follow = ({ account }: Member, { memberId }: Member) => as(account, { kind: "follow", memberId });
export const yes = ({ account }: Member, { memberId }: Member) => as(account, { kind: "answer_follow", memberId, accept: true });
