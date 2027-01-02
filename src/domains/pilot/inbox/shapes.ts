import { z } from "zod";

import { shownPhotosSchema } from "@/domains/pilot/media/port";
import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { personSchema } from "@/domains/pilot/people/port";
import { namedWineSchema } from "@/domains/pilot/wines/port";

/** What `./port`, `./rooms` and `./pages` build on: ids, times, one message and one chat of two people. Everybody else reads it from `./port`. */

export const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
export const moment = z.iso.datetime({ precision: 6 });
export const cursor = pageMarkSchema;

/** The `id` in `/pilot/inbox/chat?id=`. */
export const chatIdSchema = uuid;
export const INBOX_PAGE = 50;
/** A count stops here: 100 means 100 or more. */
export const INBOX_COUNT_MAX = 100;
export const count = z.number().int().min(0).max(INBOX_COUNT_MAX);

const wrote = { messageId: uuid, mine: z.boolean(), at: moment };
/**
 * One message as this reader sees it. A stored text is never refused, so one odd row can't close a chat. What the reader may not
 * see for a block or a withdrawn consent is left out without a word.
 *   shown    a wine page that went since is null and a photo that went since is missing, so all three can be empty
 *   removed  its writer deleted it or a moderator hid it. It doesn't say which
 */
export const messageSchema = z.discriminatedUnion("state", [
  z.strictObject({ ...wrote, state: z.literal("shown"), text: z.string().nullable(), wine: namedWineSchema.nullable(), photos: shownPhotosSchema }),
  z.strictObject({ ...wrote, state: z.literal("removed") }),
]);
export type Message = z.infer<typeof messageSchema>;

export const chatSchema = z.strictObject({
  chatId: chatIdSchema, other: personSchema, state: z.enum(["open", "waiting", "request", "closed"]),
  /** When its newest message was written, whatever became of that message, or when the chat was opened. */
  at: moment,
  /** The other person's messages after the reader's mark, without removed ones. Zero in a request, and for somebody the reader muted. */
  unread: count,
});
export type Chat = z.infer<typeof chatSchema>;
