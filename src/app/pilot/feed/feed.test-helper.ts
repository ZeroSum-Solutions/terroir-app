import { act } from "react";
import { beforeEach, vi } from "vitest";

import { FEED_REFUSALS, feedQuerySchema, feedRequestSchema, type Comment, type FeedCommand, type FeedRefusalCode, type FeedRequest, type Post } from "@/domains/pilot/feed/port";
import { audienceChange } from "@/domains/pilot/feed/rules";
import type { Audience } from "@/domains/pilot/people/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { installPeopleServer, server, type Member } from "../people/people.test-helper";

/**
 * A pretend feed for the screen tests, beside the pretend People server. It checks each request with the port's schemas. It
 * knows who wrote what, that a visitor gets what is for everyone, and who reads what a page wrote for its followers. Of other audiences
 * and of blocks it knows nothing: those are the database's, and a test takes a row away by itself.
 */
type Stored = { id: string; writer: Member & { name: string }; text: string | null; audience: Audience; version: number; deleted: boolean; photos: Post["photos"]; wines: Post["wines"]; page: { pageId: string; name: string } | null; /** False for a manager who didn't write it. */ canChange?: boolean };
type Said = { id: string; postId: string; writer: Member & { name: string }; text: string; replyTo: string | null; state: "shown" | "gone" };
type Reply = () => Response;
/** What the network does with one request. "lost": it was carried out, and the answer never came. "offline": it never arrived. */
type Fate = "lost" | "offline" | FeedRefusalCode | Promise<void>;

export const feed = {
  posts: [] as Stored[], comments: [] as Said[],
  sent: [] as FeedRequest[], next: [] as Fate[], reads: [] as string[], nextRead: [] as (FeedRefusalCode | "offline" | Promise<void> | undefined)[],
  answers: new Map<string, Response>(), page: 20,
  /** Whom and what the reader follows: the id of a person, or of a page with its name. */
  follows: new Map<string, string | null>(),
  /** What a visitor meets, and somebody who hasn't joined: the posts, the question about their age, or a part that isn't open. */
  visitors: "open" as "open" | "age" | "closed",
};
let ids = 0;
const AT = "2026-12-20T10:00:00.000000Z";
export const uuid = () => `00000000-0000-4000-8000-${String(ids += 1).padStart(12, "0")}`;
const refusal = (code: FeedRefusalCode) => Response.json({ code, message: FEED_REFUSALS[code].message }, { status: FEED_REFUSALS[code].status });
const person = ({ memberId, name }: Member & { name: string }) => ({ state: "member" as const, memberId, handle: `${name.toLowerCase()}_example`, displayName: name });

export const addPost = (writer: Stored["writer"], text: string | null, more: Partial<Stored> = {}) => {
  const post: Stored = { id: uuid(), writer, text, audience: "members", version: 1, deleted: false, photos: [], wines: [], page: null, ...more };
  feed.posts = [post, ...feed.posts];
  return post;
};
export const addComment = (post: Stored, writer: Said["writer"], text: string, more: Partial<Said> = {}) => {
  const comment: Said = { id: uuid(), postId: post.id, writer, text, replyTo: null, state: "shown", ...more };
  feed.comments = [...feed.comments, comment];
  return comment;
};

function viewOf(post: Stored): Post {
  const isMine = post.writer.account === server.account, canChange = isMine && post.canChange !== false;
  return {
    postId: post.id, author: post.page ? { state: "page", ...post.page } : person(post.writer), canChange, canDelete: isMine, postVersion: canChange ? post.version : null, audience: post.audience, text: post.text,
    photos: post.photos, wines: post.wines, postedAt: AT, changedAt: null, likes: { count: 0, mine: false }, comments: feed.comments.filter((one) => one.postId === post.id && one.state === "shown").length,
  };
}
const lineOf = (one: Said): Comment => one.state === "gone" ? { state: "gone", commentId: one.id }
  : { state: "shown", commentId: one.id, author: person(one.writer), isMine: one.writer.account === server.account, text: one.text, replyTo: one.replyTo, at: AT, likes: { count: 0, mine: false } };

/** `after` is the last row that the reader has, as in the database. */
function paged<T>(all: T[], idOf: (row: T) => string, after: string | undefined) {
  const from = after ? all.findIndex((row) => idOf(row) === after) + 1 : 0, end = from + feed.page;
  return { rows: all.slice(from, end), next: end < all.length ? idOf(all[end - 1]) : null };
}
async function read(url: URL): Promise<Response> {
  const query = feedQuerySchema.parse(Object.fromEntries(url.searchParams));
  feed.reads.push(query.view);
  const spoiled = feed.nextRead.shift();
  if (spoiled === "offline") throw new TypeError("offline");
  if (spoiled instanceof Promise) await spoiled; else if (spoiled) return refusal(spoiled);
  const mine = await server.world.reader(server.account).read({ view: "me" }), isVisitor = !mine.ok || mine.value.state !== "joined";
  if (isVisitor && feed.visitors !== "open") return feed.visitors === "closed" ? refusal("SAFETY_NOT_OPEN") : Response.json({ code: AGE_NEEDED, message: "Confirm your age." }, { status: 403 });
  const open = feed.posts.filter((post) => (!isVisitor || post.audience === "everyone")
    && (!post.page || post.audience !== "followers" || post.writer.account === server.account || feed.follows.has(post.page.pageId)));
  const answer = (body: unknown) => Response.json({ version: 1, accountId: server.account, view: query.view, body });
  if (query.view === "latest") {
    const { fromYear = 0, toYear = 9999 } = query, isAny = query.fromYear === undefined && query.toYear === undefined;
    const ofTheseYears = open.filter((post) => !post.deleted && (isAny || post.wines.some(({ vintage }) => typeof vintage === "number" && vintage >= fromYear && vintage <= toYear)));
    return answer(paged(ofTheseYears.map(viewOf), (post) => post.postId, query.after));
  }
  if (query.view === "following") return answer(paged(open.filter((post) => !post.deleted && post.writer.account !== server.account && feed.follows.has(post.page?.pageId ?? post.writer.memberId)).map(viewOf), (post) => post.postId, query.after));
  if (query.view === "follows") return answer(paged([...feed.follows].flatMap(([pageId, name]) => name === null ? [] : [{ kind: "producer_page", pageId, name, since: AT }]), (row) => row.pageId, query.after));
  if (query.view === "wine") {
    const named = open.filter((post) => !post.deleted && post.wines.some(({ wineId, editionId }) => wineId === query.id && (query.editionId === undefined || editionId === query.editionId)));
    return answer(paged(named.map(viewOf), (post) => post.postId, query.after));
  }
  if (query.view === "producer") return answer(paged(open.filter((post) => !post.deleted && post.page?.pageId === query.id).map(viewOf), (post) => post.postId, query.after));
  if (query.view === "person") return answer(paged(open.filter((post) => !post.deleted && post.page === null && post.writer.memberId === query.id).map(viewOf), (post) => post.postId, query.after));
  if (query.view === "person_comments") {
    const theirs = feed.comments.filter((one) => one.state === "shown" && one.writer.memberId === query.id).reverse();
    return answer(paged(theirs.map(({ id, postId, text }) => ({ commentId: id, postId, text, at: AT })), (row) => row.commentId, query.after));
  }
  if (query.view !== "post" && query.view !== "comments") throw new Error(`Not read by these screens: ${query.view}`);
  const post = open.find((one) => one.id === query.id), below = feed.comments.filter((one) => one.postId === query.id);
  if (!post || (post.deleted && below.length === 0)) return refusal("FEED_NOT_FOUND");
  if (query.view === "comments") return answer(paged(below.map(lineOf), (row) => row.commentId, query.after));
  return answer(post.deleted ? { state: "deleted", postId: post.id } : { state: "shown", post: viewOf(post) });
}

function carryOut(command: FeedCommand): object | FeedRefusalCode {
  const writer = { account: server.account!, memberId: "", name: "Ada" };
  const mine = feed.posts.find((post) => post.writer.account === server.account)?.writer ?? writers.get(server.account!) ?? writer;
  if (command.kind === "create_post") {
    const photos = (command.photos?.photos ?? []).map((photo) => ({ ...photo, width: 40, height: 30 }));
    const wines = command.wines.map((wine) => ({ ...wine, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: null, style: null }));
    return { postId: addPost(mine, command.text, { audience: command.audience, photos, wines, page: command.asPage === null ? null : { pageId: command.asPage, name: "Clos Exemple" } }).id, postVersion: 1 };
  }
  if (command.kind === "add_comment") {
    const post = feed.posts.find((one) => one.id === command.postId && !one.deleted);
    return post ? { postId: post.id, commentId: addComment(post, mine, command.text, { replyTo: command.replyTo }).id } : "FEED_NOT_FOUND";
  }
  if (command.kind === "delete_comment") { feed.comments = feed.comments.filter((one) => one.id !== command.commentId); return { commentId: command.commentId }; }
  if (command.kind === "follow") { feed.follows.set(command.target.id, "Clos Exemple"); return { target: command.target }; }
  if (command.kind === "unfollow") { feed.follows.delete(command.target.id); return { target: command.target }; }
  if (command.kind !== "delete_post" && command.kind !== "change_audience") throw new Error(`Not sent by these screens: ${command.kind}`);
  const post = feed.posts.find((one) => one.id === command.postId)!;
  if (command.kind === "delete_post") { post.deleted = true; return { postId: post.id }; }
  if (command.expectedVersion !== post.version) return "FEED_POST_CHANGED";
  if (audienceChange(post.audience, command.audience) === "wider") return "FEED_AUDIENCE_FIXED";
  post.audience = command.audience; post.version += 1;
  return { postId: post.id, postVersion: post.version };
}
async function run(init: RequestInit): Promise<Response> {
  const request = feedRequestSchema.parse(JSON.parse(String(init.body)));
  feed.sent.push(request);
  const fate = feed.next.shift();
  if (fate === "offline") throw new TypeError("offline");
  if (fate instanceof Promise) await fate; else if (fate && fate !== "lost") return refusal(fate);
  if (request.accountId !== server.account) return refusal("ACCOUNT_CHANGED");
  // The same key gives the first answer again, and does nothing.
  const { operationKey, command } = request, before = feed.answers.get(operationKey);
  let answer: Reply = () => before!.clone();
  if (!before) {
    const done = carryOut(command);
    if (typeof done === "string") return refusal(done as FeedRefusalCode);
    const receipt = Response.json({ version: 1, operationKey, replayed: false, kind: command.kind, ...done });
    feed.answers.set(operationKey, receipt);
    answer = () => receipt.clone();
  }
  if (fate === "lost") throw new TypeError("offline");
  return answer();
}

const writers = new Map<string, Stored["writer"]>();
/** Tells the pretend feed under which name an account writes. */
export function named(member: Member, name: string) {
  const writer = { ...member, name };
  writers.set(member.account, writer);
  return writer;
}
/** Call it once at the top of a test file, in place of `installPeopleServer`. */
export function installFeedServer(): void {
  installPeopleServer();
  beforeEach(() => {
    Object.assign(feed, { posts: [], comments: [], sent: [], next: [], reads: [], nextRead: [], answers: new Map(), page: 20, follows: new Map(), visitors: "open" });
    writers.clear();
    // Each test opens its page anew.
    window.history.replaceState(null, "", "/");
    const people = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (address: string, init?: RequestInit) => {
      const url = new URL(address, "http://local.test");
      if (url.pathname !== "/api/pilot/feed") return people(address, init);
      return init?.method === "POST" ? run(init) : read(url);
    }));
  });
}
/** Types into a field that React controls. */
export const type = (field: Element, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
export const submit = (form: Element) => act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
