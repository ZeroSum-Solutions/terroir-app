import { act } from "react";
import { vi } from "vitest";

import { FakeLearn } from "@/domains/pilot/learn/fake";
import { LEARN_REFUSALS, learnRequestSchema, LESSON_HOURLY_ALLOWANCE, type LearnAnswer, type LearnCommand, type LearnQuery, type LearnRequest, type LessonContent, type WriteAs } from "@/domains/pilot/learn/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts: Ana reads, Mo moderates, Pat manages the estate's page. */
export const [ana, mo, pat, estate, wine, v2019] = [1, 2, 3, 50, 60, 70].map(uuid);
export const content = (change: Partial<LessonContent> = {}): LessonContent => ({
  title: "Why old vines matter", summary: "What age does to a vine.", sections: [{ heading: "Fewer grapes", text: "An old vine carries less." }],
  sources: [{ title: "The Vine Growers' Handbook", by: "Example Press", url: "https://www.example.org/vines" }], wines: [], ...change,
});

/** The shared session check answers before the lane does, with words and no code. */
const answered = (answer: LearnAnswer<unknown>, body: (value: unknown) => unknown = (value) => value) => (answer.ok ? Response.json(body(answer.value))
  : Response.json({ ...(answer.refusal === "SETUP_AUTH_REQUIRED" ? {} : { code: answer.refusal }), message: "From the server." }, { status: LEARN_REFUSALS[answer.refusal].status }));

/**
 * The Learn route, answered by the in-memory port for the person who is signed in; null is a visitor. `nextRead` answers one
 * read another way, and reads of the views in `lost` get no answer. `sent` holds every command that arrived. `turnAway` answers the next
 * command before it is looked at. With `loseNext` it is carried out and its answer is lost, and `hold` keeps answers back until it is done.
 */
export function pretendLearn(signedIn: string | null = null) {
  let ids = 9000, time = Date.parse("2026-12-26T12:00:00Z");
  const learn = new FakeLearn(() => (time += 1000), () => uuid(++ids));
  for (const [accountId, moderator] of [[ana, false], [mo, true], [pat, false]] as const) {
    learn.join({ accountId, memberId: uuid(100 + Number(accountId.slice(-3))), handle: `h${accountId.slice(-1)}`, displayName: "Example Person", moderator });
  }
  learn.producers.set(estate, { name: "Example Estate", accepted: true, hidden: false, teamId: uuid(80), team: { [pat]: "manager" } });
  learn.wines.set(wine, { producer: "Example Estate", name: "Slope", style: "red", editions: { [v2019]: 2019 }, hidden: false, mergedInto: null });
  const server = { learn, signedIn, reads: [] as string[], sent: [] as LearnRequest[], nextRead: [] as (Response | "lost" | Promise<Response | null>)[], lost: [] as string[], turnAway: null as Response | null, loseNext: false, hold: Promise.resolve() };
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://test");
    if (url.pathname !== "/api/pilot/learn") throw new Error(`Not a Learn request: ${address}`);
    if (init.method === "POST") {
      const request = learnRequestSchema.parse(JSON.parse(String(init.body)));
      server.sent = [...server.sent, request];
      const { turnAway } = server;
      if (turnAway) { server.turnAway = null; return turnAway; }
      const answer = await learn.as(server.signedIn).run(request);
      await server.hold;
      if (server.loseNext) { server.loseNext = false; throw new TypeError("Failed to fetch"); }
      return answered(answer);
    }
    server.reads = [...server.reads, url.search];
    const query = Object.fromEntries(url.searchParams) as LearnQuery;
    const other = query.view === "authoring" ? null : await server.nextRead.shift();
    if (other === "lost" || server.lost.includes(query.view)) throw new TypeError("Failed to fetch");
    if (other) return other;
    return answered(await learn.as(server.signedIn).read(query), (body) => ({ version: 1, accountId: server.signedIn, view: query.view, body }));
  }));
  return server;
}

/** Sends a command as one person, past the screen, and answers the lesson it was about. */
export async function run(learn: FakeLearn, accountId: string, command: LearnCommand): Promise<string> {
  const answer = await learn.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.lessonId;
}
export const publish = (learn: FakeLearn, change: Partial<LessonContent> = {}, author: WriteAs = { kind: "terroir" }) =>
  run(learn, author.kind === "terroir" ? mo : pat, { kind: "publish", author, content: content(change) });

/** Publishes "Lesson 1" and so on, past the screen. One person may publish only so many in an hour, so they take turns. */
export async function publishMany(learn: FakeLearn, count: number, about: Partial<LessonContent> = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 1; n <= count; n += 1) {
    const accountId = uuid(500 + Math.floor(n / LESSON_HOURLY_ALLOWANCE.write_lesson));
    learn.join({ accountId, memberId: accountId, handle: "mod", displayName: "Example Person", moderator: true });
    ids[n - 1] = await run(learn, accountId, { kind: "publish", author: { kind: "terroir" }, content: content({ title: `Lesson ${n}`, ...about }) });
  }
  return ids;
}
/** Something that is waited for until `open` is called. */
export function gate() {
  let open!: () => void;
  const shut = new Promise<void>((done) => { open = done; });
  return { shut, open: async () => { open(); await settle(); } };
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

export const button = (page: Element, words: string) => [...page.querySelectorAll("button")].find((one) => one.textContent === words)!;
/** Takes the focus from what has it. A disabled button here can't be made to let go of it. */
function focusNobody() {
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  field.blur();
  field.remove();
}
const outOfUse = (one: Element | null) => Boolean(one?.closest("[inert], [hidden], :disabled"));
export const loseFocus = () => { if (outOfUse(document.activeElement)) focusNobody(); };
// A browser gives no focus to a part that can't be used, and takes it from one that can't be used any more, a moment later. This one does neither by itself.
const { focus: giveFocus } = HTMLElement.prototype;
HTMLElement.prototype.focus = function focused(this: HTMLElement, options?: FocusOptions) { if (!outOfUse(this)) giveFocus.call(this, options); };
new MutationObserver(() => setTimeout(loseFocus)).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["inert", "hidden", "disabled"] });
/** Presses a button and waits for what comes of it. It loses the focus at once, as it does by being busy, and in Safari always. */
export async function press(page: Element, words: string) {
  const one = button(page, words);
  await act(async () => {
    one.focus();
    one.click();
    if (document.activeElement === one) focusNobody();
  });
  await settle();
}
/** The words that can be read now: a part that is hidden or out of use for a moment is left out. */
export function readable(page: Element): string | null {
  const copy = page.cloneNode(true) as Element;
  copy.querySelectorAll("[hidden], [inert]").forEach((part) => part.remove());
  return copy.textContent;
}
export const links = (page: Element) => [...page.querySelectorAll("a")].map((link) => link.getAttribute("href"));
/** The fields with this label, in the order of the page. */
export const fields = (page: Element, label: string) => [...page.querySelectorAll("label")].filter((one) => one.textContent === label)
  .map((one) => page.querySelector<HTMLInputElement>(`[id="${one.htmlFor}"]`)!);
export async function type(page: Element, label: string, text: string, which = 0) {
  const field = fields(page, label)[which];
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** A return to the tab, which asks again who is here. */
export async function comeBack() {
  await act(async () => requestPilotVisibilityCheck());
  loseFocus();
  await settle();
}
/** A device that keeps nothing in its tabs. */
export const keepNothing = () => vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
/** Keeps back the answers to reads of this view until it is opened. */
export function holdReads(view: string) {
  const answer = gate(), { fetch } = globalThis;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { if (address.includes(`view=${view}`)) await answer.shut; return fetch(address, init); });
  return answer;
}
/** The words of everything that is brought into view from now on. */
export function scrolledWords(): (string | null)[] {
  const words: (string | null)[] = [];
  HTMLElement.prototype.scrollIntoView = function scrolled(this: HTMLElement) { words.push(this.textContent); };
  return words;
}
/** The words of everything that got the focus, as they were at that moment: a browser can't focus a line that is still empty. */
export function focusedWords(): (string | null)[] {
  const words: (string | null)[] = [], { focus } = HTMLElement.prototype;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function focused(this: HTMLElement, options) { words.push(this.textContent); focus.call(this, options); });
  return words;
}
