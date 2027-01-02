import { act, type ReactElement } from "react";
import { vi } from "vitest";

import { FEED_REFUSALS, feedRequestSchema, type Post } from "@/domains/pilot/feed/port";
import { uploadRequestSchema } from "@/domains/pilot/media/port";
import { FakeProducers } from "@/domains/pilot/producers/fake";
import { asShown, type Said } from "@/domains/pilot/producers/fake-stage";
import {
  PRODUCER_REFUSALS, producerRequestSchema, type ProducerQuery, type ProducerRefusalCode, type ProducerRequest, type ProducerResult,
} from "@/domains/pilot/producers/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

export type Who = { accountId: string; memberId: string };
type Answer = Response | undefined;
/** These answer the same to everyone, so the route names no account with them. */
const FOR_ALL = ["directory", "wines", "of_wine"];

/** The producers route and the account route, answered by the in-memory port for the person who is signed in; null is a visitor. */
export function pretendProducers() {
  const world = new FakeProducers();
  const server = {
    world, signedIn: null as string | null, /** The question who is signed in gets no answer. */ accountDown: false, /** Every read is answered for this account instead. */ readsAs: null as string | null, reads: [] as string[], sent: [] as ProducerRequest[],
    /** Answers one read another way, or when it settles; undefined lets the port answer after all. */ nextRead: [] as (Answer | Promise<Answer>)[],
    /** The same for what is sent. `lostAfter`: the port carries it out, and the answer gets lost. */ nextSend: [] as (Answer | "lostAfter")[],
    /** What a photo that is sent waits for. */ upload: Promise.resolve() as Promise<void>,
    /** Whom People finds by handle. */ found: [] as { memberId: string; handle: string }[],
    /** What the page wrote, newest first. Null while the database has no posts by a page. */ posts: null as Post[] | null,
  };
  const refused = (code: ProducerRefusalCode) => refusal(code, PRODUCER_REFUSALS[code].status, PRODUCER_REFUSALS[code].message);
  /** As much of the feed as a page's posts need. The team is asked as the database asks it. */
  async function feed({ method, body }: RequestInit) {
    const no = (code: "SAFETY_NOT_OPEN" | "FEED_NOT_FOUND") => refusal(code, FEED_REFUSALS[code].status, FEED_REFUSALS[code].message);
    if (server.posts === null) return no("SAFETY_NOT_OPEN");
    if (method !== "POST") return Response.json({ version: 1, accountId: server.signedIn, view: "producer", body: { rows: server.posts, next: null } });
    const { operationKey, command } = feedRequestSchema.parse(JSON.parse(String(body)));
    if (command.kind !== "create_post" || command.asPage === null) throw new Error(`Not a post by a page: ${command.kind}`);
    const post = await world.writePost(server.signedIn!, command.asPage);
    if (!post.ok) return no("FEED_NOT_FOUND");
    server.posts = [postBy(command.asPage, command.text!, post.value), ...server.posts];
    return Response.json({ version: 1, operationKey, replayed: false, kind: command.kind, postId: post.value, postVersion: 1 });
  }
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account" && server.accountDown) return lost();
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (url.startsWith("/api/pilot/people?view=find&")) {
      return Response.json({ version: 1, view: "find", people: server.found.map(({ memberId, handle }) => ({ state: "member", memberId, handle, displayName: `Name of ${handle}` })) });
    }
    if (url.startsWith("/api/pilot/feed")) return feed(init);
    if (url === "/api/pilot/media") {
      const { operationKey, command } = uploadRequestSchema.parse(JSON.parse(String((init.body as FormData).get("request"))));
      await server.upload;
      return Response.json({ version: 1, operationKey, replayed: false, command, photo: { mediaId: await world.addPhoto(server.signedIn!), width: 40, height: 30 } });
    }
    if (url === "/api/pilot/producers" && init.method === "POST") {
      const request = producerRequestSchema.parse(JSON.parse(String(init.body)));
      server.sent = [...server.sent, request];
      const other = server.nextSend.shift();
      if (other instanceof Response) return other;
      const answer = await world.as(server.signedIn).run(request);
      if (other === "lostAfter") return lost();
      return answer.ok ? Response.json(answer.value) : refused(answer.refusal);
    }
    if (init.method !== undefined || !url.startsWith("/api/pilot/producers?")) throw new Error(`Not a request to producers: ${url}`);
    const asked = Object.fromEntries(new URL(url, "http://test").searchParams) as unknown as ProducerQuery;
    server.reads = [...server.reads, url.slice(url.indexOf("?"))];
    const other = await server.nextRead.shift();
    if (other) return other;
    const reader = server.readsAs ?? server.signedIn;
    const answer = await world.as(reader).read(asked);
    if (!answer.ok) return refused(answer.refusal);
    return Response.json({ version: 1, accountId: FOR_ALL.includes(asked.view) ? null : reader, view: asked.view, body: answer.value });
  }));
  return server;
}
export const refusal = (code: string, status: number, message = "From the server.") => Response.json({ code, message }, { status });
export const lost = () => new Response("<html>", { status: 502 });
export const postBy = (pageId: string, text: string, postId: string = crypto.randomUUID()): Post => ({
  postId, author: { state: "page", pageId, name: "Bodega Ejemplo" }, canChange: false, canDelete: false, postVersion: null, audience: "everyone", text,
  photos: [], wines: [], postedAt: "2026-12-20T10:00:00.000000Z", changedAt: null, likes: { count: 0, mine: false }, comments: 0,
});

/** Sends commands as one person, past the screen, with the ids that are there now, and answers with the last result. */
export async function run(world: FakeProducers, accountId: string, ...commands: Said[]): Promise<ProducerResult> {
  let last: ProducerResult | null = null;
  for (const said of commands) {
    const command = await asShown(world.as(accountId), said);
    const request: ProducerRequest = { version: 1, accountId, operationKey: crypto.randomUUID(), command };
    const answer = await world.as(accountId).run(request);
    if (!answer.ok) throw new Error(answer.refusal);
    last = answer.value;
  }
  return last!;
}
/** One person claims a page and a moderator accepts it. `claimsSeen` counts the claims made on it before, and this one. */
export async function accept(world: FakeProducers, accountId: string, pageId: string, claimsSeen = 1) {
  const { claimId } = await run(world, accountId, { kind: "claim", pageId, statement: "I make the wine here." });
  const mod = await world.join("mod_test");
  await world.setStanding(mod.accountId, { moderator: true });
  await run(world, mod.accountId, { kind: "decide_claim", claimId: claimId!, accept: true, note: "Fits.", claimsSeen });
}

/** Draws a part of the app for one person, or for a visitor, and waits for what it reads. */
export async function show(server: ReturnType<typeof pretendProducers>, element: ReactElement, who: Who | null) {
  server.signedIn = who?.accountId ?? null;
  const page = await mount(element);
  await settle();
  return page;
}
/** Leaves nothing for the next test. The page remembers whose it was. */
export async function endTest() {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
}
/** Lets every read that is on its way arrive, and every pause in typing end. */
export async function settle(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
export async function type(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
export const button = (words: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === words);
export const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
export const labelled = (label: string) => document.querySelector(`[aria-label="${label}"]`)!;
export const dialog = () => document.querySelector("dialog");
export const title = () => dialog()?.querySelector("h2")?.textContent;
export const text = () => document.body.textContent;
/** What a person can see: the words outside every part that is hidden. */
export const seen = () => {
  const page = document.body.cloneNode(true) as HTMLElement;
  for (const part of page.querySelectorAll("[hidden]")) part.remove();
  return page.textContent;
};
export const status = () => [...document.querySelectorAll('[role="status"]')].map((line) => line.textContent).filter(Boolean);
export const press = async (words: string) => { await click(button(words)!); await settle(); };
export const pressLabelled = async (label: string) => { await click(labelled(label)); await settle(); };
export const submit = async () => { await act(async () => document.querySelector("form")!.requestSubmit()); await settle(); };
/** The person returns to the tab, and everything is asked again. */
export const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** Holds back the answer to what is sent next, until it is let go. The port has carried it out by then. */
export function holdAnswers() {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let go: () => void = () => undefined;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const response = await answer(url, init);
    if (init?.method === "POST") await new Promise<void>((resolve) => { go = resolve; });
    return response;
  });
  return async () => { vi.mocked(fetch).mockImplementation(answer); await act(async () => go()); await settle(); };
}
/** Whether a link of the app would lead away now. */
export async function leaves() {
  const event = new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: {} });
  await act(async () => { window.dispatchEvent(event); });
  return !event.defaultPrevented;
}
