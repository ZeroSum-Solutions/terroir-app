import type { NamedWine } from "@/domains/pilot/wines/port";

import type { People, Profile } from "./fake-people";
import { type Keyed, pair, refuse } from "./fake-tools";
import type { InboxCommand, InboxRead, Message } from "./port";

type Sent = Pick<Extract<InboxCommand, { kind: "send" }>, "text" | "wine" | "photos">;
export type MessageRow = Sent & { messageId: string; chatId: string; /** A member id. */ by: string; at: string; deleted: boolean };

/** The messages of `./fake`, in chats and in rooms, with the wines and photos that they can hold. */
export function createMessages({ profileOf }: People) {
  let rows: MessageRow[] = [];
  const wines = new Map<string, NamedWine>();
  const photos = new Map</* the photo */ string, /* its account */ string>();
  /** Photos on what somebody wrote as a producer's page. They have no other use, or that would tell who it was. */
  const onAnswers = new Set<string>();
  /** What a moderator hid. */
  const hidden = new Set<string>();
  const isRemoved = (row: MessageRow) => row.deleted || hidden.has(row.messageId);
  const wineAt = ({ wineId, editionId }: NonNullable<Sent["wine"]>) => (hidden.has(wineId) ? null : wines.get(pair(wineId, editionId ?? "")) ?? null);

  return {
    hidden, photos, isRemoved,
    /** Oldest first. */
    all: (): readonly MessageRow[] => rows,
    within: (chatId: string) => rows.filter((row) => row.chatId === chatId),
    addWine({ producer = "Clos Exemple", name = "Les Terrasses", vintage = 2019, style = "red" }: Partial<NamedWine>) {
      const [wineId, editionId] = [crypto.randomUUID(), crypto.randomUUID()];
      wines.set(pair(wineId, editionId), { wineId, editionId, producer, name, vintage, style });
      wines.set(pair(wineId, ""), { wineId, editionId: null, producer, name, vintage: null, style });
      return { wineId, editionId };
    },
    /** What `send` asks last, before anything is stored. */
    assertCanHold(me: Profile, { wine, photos: attached }: Sent, asPage = false): void {
      const isTaken = (mediaId: string) => (asPage ? rows.some((row) => row.photos.some((photo) => photo.mediaId === mediaId)) : onAnswers.has(mediaId));
      // The wine first, as the database does.
      if (wine && !wineAt(wine)) refuse("INBOX_WINE_NOT_FOUND");
      if (attached.some(({ mediaId }) => photos.get(mediaId) !== me.accountId || isTaken(mediaId))) refuse("MEDIA_NOT_FOUND");
    },
    add(by: Profile, chatId: string, at: string, { text, wine, photos: attached }: Sent, asPage = false): MessageRow {
      if (asPage) for (const { mediaId } of attached) onAnswers.add(mediaId);
      const row = { messageId: crypto.randomUUID(), chatId, by: by.memberId, at, deleted: false, text, wine, photos: attached };
      rows = [...rows, row];
      return row;
    },
    shownTo(me: Profile, row: MessageRow): Message {
      const wrote = { messageId: row.messageId, mine: row.by === me.memberId, at: row.at };
      if (isRemoved(row)) return { ...wrote, state: "removed" };
      const shown = row.photos.filter(({ mediaId }) => photos.has(mediaId)).map((photo) => ({ ...photo, width: 800, height: 600 }));
      return { ...wrote, state: "shown", text: row.text, wine: row.wine && wineAt(row.wine), photos: shown };
    },
    /** Whether it changed something. */
    remove(accountId: string, messageId: string): boolean {
      const row = rows.find((message) => message.messageId === messageId && profileOf(message.by).accountId === accountId) ?? refuse("INBOX_NOT_FOUND");
      if (row.deleted) return false;
      const had = row.photos;
      Object.assign(row, { deleted: true, text: null, wine: null, photos: [] });
      // A photo that loses its last use is deleted.
      for (const { mediaId } of had) if (!rows.some((message) => message.photos.some((photo) => photo.mediaId === mediaId))) photos.delete(mediaId);
      return true;
    },
    writtenBy: (accountId: string): Keyed<InboxRead<"records">["messages"][number]>[] =>
      rows.filter((row) => !row.deleted && profileOf(row.by).accountId === accountId).map(({ messageId, chatId, at, text, wine, photos: had }) =>
        ({ key: pair(at, messageId), row: { messageId, chatId, at, text, wine, photoIds: had.filter(({ mediaId }) => photos.has(mediaId)).map(({ mediaId }) => mediaId) } })),
  };
}
export type Messages = ReturnType<typeof createMessages>;
