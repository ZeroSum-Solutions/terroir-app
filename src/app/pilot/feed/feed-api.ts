import { z } from "zod";

import {
  FEED_REFUSALS, feedReceiptSchema, feedViewAnswerSchema, matchesFeedReceipt, type FeedCommand, type FeedQuery, type FeedReceipt, type FeedRequest,
} from "@/domains/pilot/feed/port";
import type { PickedWine } from "@/domains/pilot/wines/port";
import { gateRefusalSchema, NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { sendSetup, type Sent } from "../setup/setup-api";

const API = "/api/pilot/feed";
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
const READ_FAILED = "Terroir can't answer right now. Try again in a moment.";
/** Without an end, a dead connection would keep the person on the page. */
const GIVE_UP_MS = 30_000;
const MAYBE_SAVED = "We didn't get an answer, so we don't know if this was saved. Check the connection and try again. Nothing is saved twice.";

type Asked = { [V in FeedQuery["view"]]: Omit<Extract<FeedQuery, { view: V }>, "view"> };
type Answer<V extends FeedQuery["view"]> = z.infer<ReturnType<typeof feedViewAnswerSchema<V>>>;

/** Never throws. */
async function read<V extends FeedQuery["view"]>(view: V, asked: Asked[V], signal?: AbortSignal): Promise<Sent<Answer<V>>> {
  const query = new URLSearchParams({ view, ...asked as Record<string, string> });
  const sent = await sendSetup<Answer<V>>(`${API}?${query}`, feedViewAnswerSchema(view) as unknown as z.ZodType<Answer<V>>, { signal });
  if (sent.ok || !sent.code.startsWith("HTTP_")) return sent;
  // The route's shared reader asks for a sign-in with a status and words, and no code.
  return sent.status === 401 ? { ...sent, code: "SETUP_AUTH_REQUIRED", message: FEED_REFUSALS.SETUP_AUTH_REQUIRED.message } : { ...sent, message: READ_FAILED };
}
const from = (after: string | null) => after === null ? {} : { after };
/** The first and the last vintage to look for, both included. At least one of them. */
export type Years = { fromYear?: number; toYear?: number };
/** One page of every post the reader may see, newest first. With years: only those that name a wine of such a vintage. */
export const readLatest = (after: string | null, signal?: AbortSignal, years: Years | null = null) => read("latest", { ...years, ...from(after) }, signal);
/** The same for what the reader chose: posts by people and producers they follow, and with a wine they watch. Not their own. */
export const readFollowing = (after: string | null, signal?: AbortSignal) => read("following", from(after), signal);
/** The same for the posts that name one wine, or with an edition one vintage of it. */
export const readWinePosts = ({ wineId, editionId }: PickedWine, after: string | null, signal?: AbortSignal) =>
  read("wine", { id: wineId, ...(editionId === null ? {} : { editionId }), ...from(after) }, signal);
/** And for the posts that one producer's page wrote. */
export const readPagePosts = (pageId: string, after: string | null, signal?: AbortSignal) => read("producer", { id: pageId, ...from(after) }, signal);
/** And for what one person wrote under their own name. */
export const readPersonPosts = (memberId: string, after: string | null, signal?: AbortSignal) => read("person", { id: memberId, ...from(after) }, signal);
/** One page of the producers that the reader follows, the latest first. */
export const readFollowedPages = (after: string | null, signal?: AbortSignal) => read("follows", from(after), signal);
export const readPost = (id: string, signal?: AbortSignal) => read("post", { id }, signal);
/** One page of what the reader may see below a post, oldest first. */
export const readComments = (id: string, after: string | null, signal?: AbortSignal) => read("comments", { id, ...from(after) }, signal);

/** One page of what one person wrote below posts, newest first. For moderators. */
export const readPersonComments = (memberId: string, after: string | null, signal?: AbortSignal) => read("person_comments", { id: memberId, ...from(after) }, signal);

/**
 * Sends one command, once, and never throws. A refusal keeps the server's own words. No answer, or one that doesn't prove that
 * this command was done, is a 502 or 0: "we don't know", never "it was not saved".
 */
export async function sendFeed(accountId: string, operationKey: string, command: FeedCommand): Promise<Sent<FeedReceipt>> {
  const unknown = (status: 0 | 502): Sent<FeedReceipt> => ({ ok: false, status, code: "NO_ANSWER", message: MAYBE_SAVED });
  const request: FeedRequest = { version: 1, accountId, operationKey, command };
  try {
    const response = await fetch(API, {
      method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const answer = feedReceiptSchema.safeParse(payload);
      return answer.success && matchesFeedReceipt(request, answer.data) ? { ok: true, data: answer.data } : unknown(502);
    }
    const refusal = refusalSchema.safeParse(payload);
    if (refusal.success) return { ok: false, status: response.status, ...refusal.data };
    // The app's own gate answers with words and no code, before the route runs.
    return response.status === 403 && gateRefusalSchema.safeParse(payload).success
      ? { ok: false, status: 403, code: "NOT_ALLOWED", message: NOT_ALLOWED } : unknown(502);
  } catch {
    return unknown(0);
  }
}
