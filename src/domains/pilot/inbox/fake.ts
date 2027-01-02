import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { createMessages, type MessageRow } from "./fake-messages";
import { createNotices } from "./fake-notices";
import { createPages } from "./fake-pages";
import { createPeople, type Profile } from "./fake-people";
import { createRooms } from "./fake-rooms";
import { HOUR, type Keyed, pageOf, pair, refuse, settle } from "./fake-tools";
import type { InboxWorld } from "./fake-world";
import {
  chatState, INBOX_COUNT_MAX, INBOX_RECEIVED_DAYS, inboxQuerySchema, inboxRequestSchema, nextMessage,
  type Chat, type ChatState, type InboxCommand, type InboxQuery, type InboxRead, type InboxResult, type InboxView, type Message, type NextMessage, type Side,
} from "./port";

export type { InboxWorld, Joined } from "./fake-world";

/**
 * The inbox port in memory, for tests and local screens until the tables exist. It follows the rules that `port.ts` gives the
 * database, holds invented people only, and forgets everything when the process ends. It is never a production adapter.
 */

type ChatRow = { chatId: string; at: string; sides: { memberId: string; joined: boolean; leftAt: string | null; seen: string }[] };
type Command<K extends InboxCommand["kind"]> = Extract<InboxCommand, { kind: K }>;

export function createInboxWorld(clock: () => number = Date.now): InboxWorld {
  const people = createPeople(clock);
  const { now, moment, profileOf, joined, withdrawn, gone, blocked, muted, nameOf, canOpen, assertStanding, assertCanAct } = people;
  const messages = createMessages(people);
  const { hidden, isRemoved } = messages;
  const rooms = createRooms(people, messages);
  const pages = createPages(people, messages);
  const things = new Set<string>();
  const chats: ChatRow[] = [];

  /** Somebody who has not said yes keeps their name to those who can open their page. */
  const nameFor = (them: Profile, saidYes: boolean): Chat["other"] => (saidYes || gone(them) || canOpen(them) ? nameOf(them) : { state: "hidden", memberId: them.memberId });
  const notices = createNotices({
    moment, canSee: (id) => things.has(id) && !hidden.has(id), isOpen: (memberId) => profileOf(memberId).closed === null, nameOf: (memberId) => nameOf(profileOf(memberId)),
    reaches: (by, to) => !blocked(profileOf(by), profileOf(to)) && !muted(profileOf(to), profileOf(by)),
  });

  const between = (one: Profile, other: Profile) => chats.filter(({ sides }) => [one, other].every(({ memberId }) => sides.some((side) => side.memberId === memberId)));
  const sideOf = ({ joined: yes, leftAt }: ChatRow["sides"][number]): Side => ({ joined: yes, left: leftAt !== null });

  /** One chat as one of its two people finds it, or null for anybody else. */
  function look(me: Profile, chat: ChatRow | undefined) {
    const mine = chat?.sides.find((side) => side.memberId === me.memberId);
    const other = chat?.sides.find((side) => side.memberId !== me.memberId);
    if (!chat || !mine || !other) return null;
    const them = profileOf(other.memberId);
    const isThere = mine.joined || messages.within(chat.chatId).some((row) => !isRemoved(row));
    const state = isThere ? chatState({ mine: sideOf(mine), other: sideOf(other), blocked: blocked(me, them), unreachable: gone(them) || withdrawn(them) }) : null;
    const takenBack = messages.within(chat.chatId).every((row) => row.by !== me.memberId || row.deleted);
    return { chat, mine, other, them, state, takenBack };
  }
  type Found = NonNullable<ReturnType<typeof look>> & { state: ChatState };
  const isFound = (found: ReturnType<typeof look>): found is Found => found !== null && found.state !== null;
  function chatFor(me: Profile, chatId: string): Found {
    const found = look(me, chats.find((chat) => chat.chatId === chatId));
    return isFound(found) ? found : refuse("INBOX_NOT_FOUND");
  }
  const newestWith = (me: Profile, them: Profile) => look(me, between(me, them).at(-1));

  /** Oldest first: every message but those of somebody else whose consent is withdrawn. The caller has found the chat. */
  const messagesIn = (me: Profile, { chatId }: ChatRow) =>
    messages.within(chatId).filter((row) => row.by === me.memberId || !withdrawn(profileOf(row.by)));

  function chatOf(me: Profile, { chat, mine, other, them, state }: Found): Chat {
    const counts = mine.joined && other.joined && them.closed === null && !muted(me, them);
    const unread = counts ? messagesIn(me, chat).filter((row) => row.by !== me.memberId && row.at > mine.seen && !isRemoved(row)).length : 0;
    return { chatId: chat.chatId, other: nameFor(them, other.joined), state, at: chat.at, unread: Math.min(unread, INBOX_COUNT_MAX) };
  }
  function chatRows(me: Profile, view: "chats" | "requests"): Keyed<Chat & { last: Message | null }>[] {
    return chats.map((chat) => look(me, chat)).filter(isFound).flatMap((found) => {
      if ((found.state === "request") !== (view === "requests")) return [];
      const seen = messagesIn(me, found.chat);
      if (view === "requests" && muted(me, found.them)) return [];
      const newest = seen.at(-1);
      return [{ key: pair(found.chat.at, found.chat.chatId), row: { ...chatOf(me, found), last: newest ? messages.shownTo(me, newest) : null } }];
    });
  }
  const noticeRows = (me: Profile) => notices.listFor(me.memberId).map((row) => ({ key: pair(row.at, row.noticeId), row }));
  function receivedRows(me: Profile): Keyed<InboxRead<"received">["rows"][number]>[] {
    const from = new Date(now() - (INBOX_RECEIVED_DAYS * 24 * HOUR) / 1000).toISOString();
    const ofTwo = messages.all().flatMap((row) => {
      const found = look(me, chats.find(({ chatId }) => chatId === row.chatId));
      if (!found || row.by === me.memberId || isRemoved(row) || row.at < from || (found.mine.leftAt !== null && row.at > found.mine.leftAt)) return [];
      // Another view shows it.
      if (found.state !== null && !withdrawn(found.them)) return [];
      return [{ key: pair(row.at, row.messageId), row: { messageId: row.messageId, at: row.at, memberId: gone(found.them) ? null : found.them.memberId } }];
    });
    return [...ofTwo, ...[...rooms.received(me), ...pages.received(me)].filter(({ row }) => row.at >= from)];
  }

  const nextAfter = (found: ReturnType<typeof look>, followsMe: boolean) =>
    nextMessage(found && { mine: sideOf(found.mine), other: sideOf(found.other), takenBack: found.takenBack }, followsMe);
  type Reached = { them: Profile; found: ReturnType<typeof look>; next: NextMessage };
  /** What a message to this member id reaches and does. `with` answers by the same rule. */
  function reach(me: Profile, memberId: string): Reached {
    const them = profileOf(memberId);
    if (them.accountId === me.accountId) refuse("INBOX_SELF");
    if (blocked(me, them) || gone(them) || withdrawn(them)) refuse("INBOX_NOT_FOUND");
    const found = newestWith(me, them);
    return { them, found, next: nextAfter(found, people.follows(them, me)) };
  }
  /** The same for a message into a chat that the writer has open. */
  function within(me: Profile, chatId: string): Reached {
    const found = chatFor(me, chatId);
    if (found.state === "closed") refuse("INBOX_CLOSED");
    return { them: found.them, found, next: nextAfter(found, people.follows(found.them, me)) };
  }
  /** A first message goes only to somebody whose page the writer could open. */
  function assertCanOpen({ them, next }: Reached): void {
    if (next !== "same_chat" && next !== "wait" && !canOpen(them)) refuse("INBOX_NOT_FOUND");
  }
  /** `before` is the newest chat until now. A no in it goes on in this one. */
  function start(me: Profile, them: Profile, both: boolean, before: ReturnType<typeof look> = null): ChatRow {
    const noAt = !both && before && !before.other.joined ? before.other.leftAt : null;
    const side = ({ memberId }: Profile, yes: boolean, leftAt: string | null = null) => ({ memberId, joined: yes, leftAt, seen: "" });
    const chat = { chatId: crypto.randomUUID(), at: moment(), sides: [side(me, true), side(them, both, noAt)] };
    chats.push(chat);
    return chat;
  }
  function bothSayYes({ sides }: ChatRow): void {
    for (const side of sides) Object.assign(side, { joined: true, leftAt: null });
  }

  function send(me: Profile, command: Command<"send">) {
    const { to } = command;
    if (to.kind !== "chat" && to.from !== me.memberId) refuse("INBOX_PROFILE_CHANGED");
    assertStanding(me);
    if (!people.isOn("message")) refuse("SAFETY_NOT_OPEN");
    if (to.kind === "room") return sendToRoom(me, to.chatId, command);
    if (to.kind === "page" || to.kind === "as_page" || (to.kind === "chat" && pages.has(to.chatId))) {
      const { row, state } = pages.send(me, command);
      return arrived(row, state);
    }
    const reached = to.kind === "member" ? reach(me, to.memberId) : within(me, to.chatId);
    const { them, found, next } = reached;
    if (next === "wait") refuse("INBOX_REQUEST_WAITS");
    const asks = next === "new_request" || next === "same_request";
    assertCanOpen(reached);
    const spend = assertCanAct(me, asks ? "message_request" : "message");
    if (asks && command.photos.length > 0) refuse("INBOX_PHOTOS_LATER");
    messages.assertCanHold(me, command);
    spend();
    const chat = found && (next === "same_chat" || next === "same_request") ? found.chat : start(me, them, next === "new_chat", found);
    if (next === "same_chat") bothSayYes(chat);
    chat.at = moment();
    return arrived(messages.add(me, chat.chatId, chat.at, command), asks ? "waiting" : "open");
  }
  function sendToRoom(me: Profile, chatId: string, command: Command<"send">) {
    if (rooms.byChat(me, chatId).state === "closed") refuse("INBOX_CLOSED");
    const spend = assertCanAct(me, "message");
    messages.assertCanHold(me, command);
    spend();
    return arrived(messages.add(me, chatId, moment(), command), "open");
  }
  const arrived = ({ chatId, messageId, at }: MessageRow, state: "open" | "waiting") => ({ kind: "send" as const, chatId, messageId, at, state });

  /** The rest answer whether they changed something. */
  function leave(me: Profile, { chatId, onlyRequest }: Command<"leave">): boolean {
    if (pages.has(chatId)) return pages.leave(me, chatId, onlyRequest);
    const { mine, them } = look(me, chats.find((chat) => chat.chatId === chatId)) ?? refuse("INBOX_NOT_FOUND");
    if (mine.leftAt !== null) return false;
    if (onlyRequest && mine.joined) refuse("INBOX_ANSWERED");
    mine.leftAt = moment();
    // A no goes for what that person asked since as well. The page it was given on may not have shown that yet.
    const asked = mine.joined ? undefined : newestWith(me, them)?.mine;
    if (asked && !asked.joined) asked.leftAt ??= mine.leftAt;
    return true;
  }
  function accept(me: Profile, { chatId }: Command<"accept">): boolean {
    assertStanding(me);
    const { mine, state } = chatFor(me, chatId);
    if (state !== "request") return false;
    assertCanAct(me, "accept_chat")();
    mine.joined = true;
    return true;
  }
  function seen(me: Profile, { chatId, messageId }: Command<"seen">): boolean {
    if (rooms.has(chatId)) return rooms.see(me, chatId, messageId);
    if (pages.has(chatId)) return pages.see(me, chatId, messageId);
    const { chat, mine, other } = chatFor(me, chatId);
    const { at } = messagesIn(me, chat).find((row) => row.messageId === messageId) ?? refuse("INBOX_NOT_FOUND");
    if (!mine.joined || !other.joined || at <= mine.seen) return false;
    mine.seen = at;
    return true;
  }

  function signedIn(accountId: string | null, shown = accountId) {
    const account = people.account(accountId);
    if (shown !== accountId) refuse(ACCOUNT_CHANGED);
    return account.turnedOff ? refuse("SETUP_ACTOR_DISABLED") : account;
  }

  /** `me` is null for `delete` alone, which asks for no membership. */
  function act(accountId: string, me: Profile | null, command: InboxCommand) {
    const outcome = (done: boolean) => ({ outcome: done ? "done" as const : "unchanged" as const });
    if (command.kind === "delete") return { ...command, ...outcome(messages.remove(accountId, command.messageId)) };
    if (me === null) return refuse("PEOPLE_NOT_JOINED");
    switch (command.kind) {
      case "send": return send(me, command);
      case "accept": return { ...command, ...outcome(accept(me, command)) };
      case "leave": return { kind: command.kind, chatId: command.chatId, ...outcome(leave(me, command)) };
      case "seen": return { kind: command.kind, chatId: command.chatId, ...outcome(seen(me, command)) };
      case "notices_seen": return { kind: command.kind, ...outcome(notices.see(me.memberId, command.until)) };
    }
  }
  function run(accountId: string | null, sent: unknown): InboxResult {
    if (accountId === null) refuse("SETUP_AUTH_REQUIRED");
    const { data } = inboxRequestSchema.safeParse(sent);
    if (!data) return refuse("INBOX_REQUEST_INVALID");
    const { operationKey, command } = data;
    const account = signedIn(accountId, data.accountId);
    const me = command.kind === "delete" ? null : joined(accountId);
    const asked = JSON.stringify(command);
    const first = account.answers.get(operationKey);
    if (first) return first.asked === asked ? { ...first.result, replayed: true } : refuse("INBOX_KEY_CONFLICT");
    const result: InboxResult = { version: 1, operationKey, replayed: false, ...act(accountId, me, command) };
    if (command.kind !== "seen" && command.kind !== "notices_seen") account.answers.set(operationKey, { asked, result });
    return result;
  }

  function read(accountId: string | null, sent: unknown): InboxRead<InboxView> {
    const account = signedIn(accountId);
    const { data: query } = inboxQuerySchema.safeParse(sent);
    if (!query) return refuse("INBOX_REQUEST_INVALID");
    const answered = { version: 1 as const, accountId: account.accountId };
    if (query.view === "records") {
      const { rows, next } = pageOf(messages.writtenBy(account.accountId), query.after, "oldest");
      return { ...answered, view: "records", messages: rows, next };
    }
    const me = joined(account.accountId);
    if (!account.ageConfirmed) refuse("PEOPLE_AGE_NEEDED");
    const open = (): Keyed<InboxRead<"chats">["rows"][number]>[] => [...chatRows(me, "chats"), ...rooms.rows(me), ...pages.rows(me)];
    switch (query.view) {
      case "counts": {
        const [unread, requests, fresh] = [open().filter(({ row }) => row.unread > 0), chatRows(me, "requests"), noticeRows(me).filter(({ row }) => row.isNew)]
          .map((rows) => Math.min(rows.length, INBOX_COUNT_MAX));
        return { ...answered, view: "counts", me: me.memberId, chats: unread, requests, notices: fresh, pages: pages.counts(me) };
      }
      case "chats": return { ...answered, view: "chats", ...pageOf(open(), query.after, "newest") };
      case "requests": return { ...answered, view: "requests", ...pageOf(chatRows(me, "requests"), query.after, "newest") };
      case "received": return { ...answered, view: "received", ...pageOf(receivedRows(me), query.after, "newest") };
      case "notices": return { ...answered, view: "notices", ...pageOf(noticeRows(me), query.after, "newest") };
      case "with": {
        const reached = profileOf(query.id).accountId === me.accountId ? refuse("INBOX_NOT_FOUND") : reach(me, query.id);
        assertCanOpen(reached);
        const { them, found, next } = reached;
        const chatId = found && ["open", "waiting", "request"].includes(found.state ?? "") ? found.chat.chatId : null;
        return { ...answered, view: "with", from: me.memberId, other: nameFor(them, found?.other.joined === true), chatId, message: next === "wait" ? "wait" : next.endsWith("request") ? "as_request" : "at_once" };
      }
      case "with_page": return { ...answered, view: "with_page", ...pages.withPage(me, query.pageId) };
      case "page_chats": return { ...answered, view: "page_chats", ...pages.ofPage(me, query.pageId, query.after) };
      case "room": return { ...answered, view: "room", me: me.memberId, room: rooms.byClub(me, query.clubId) };
      case "chat": {
        if (rooms.has(query.id)) {
          const room = rooms.byChat(me, query.id);
          const { rows, next } = pageOf(rooms.messagesIn(me, room).map((row) => ({ key: pair(row.at, row.messageId), row: rooms.shownTo(me, row) })), query.before, "newest");
          return { ...answered, view: "chat", me: me.memberId, chat: rooms.roomOf(me, room), messages: rows.reverse(), next, seenByOther: null };
        }
        if (pages.has(query.id)) return { ...answered, view: "chat", me: me.memberId, ...pages.read(me, query.id, query.before) };
        const found = chatFor(me, query.id);
        const { chat, mine, other, them } = found;
        const all = messagesIn(me, chat);
        const { rows, next } = pageOf(all.map((row) => ({ key: pair(row.at, row.messageId), row: messages.shownTo(me, row) })), query.before, "newest");
        const marks = mine.joined && other.joined && nameOf(them).state === "member";
        const seenByOther = marks ? all.findLast((row) => row.by === me.memberId && row.at <= other.seen)?.messageId ?? null : null;
        return { ...answered, view: "chat", me: me.memberId, chat: chatOf(me, found), messages: rows.reverse(), next, seenByOther };
      }
    }
  }

  return {
    ...people.world,
    async block(by, of, yes = true) {
      await people.world.block(by, of, yes);
      if (!yes) return;
      rooms.block(by, of);
      // It ended the follows, so the notices of those are forgotten, as the port says.
      for (const [to, other] of people.bothWays(by, of)) {
        for (const kind of ["followed", "follow_asked", "follow_accepted"] as const) notices.forget({ to: to.memberId, by: other.memberId, kind, about: null });
      }
    },
    async close(accountId) {
      const [profile, at] = [joined(accountId), moment()];
      for (const { sides } of chats) {
        const [mine, other] = [sides.find(({ memberId }) => memberId === profile.memberId), sides.find(({ memberId }) => memberId !== profile.memberId)];
        if (!mine || !other) continue;
        // Somebody on either side of a block has left it too, so that no later unblock brings it back.
        for (const side of blocked(profile, profileOf(other.memberId)) ? [mine, other] : [mine]) side.leftAt ??= at;
      }
      rooms.closeProfile(profile);
      pages.closeProfile(profile);
      people.close(profile);
      notices.close(profile.memberId);
    },
    async addWine(wine = {}) { return messages.addWine(wine); },
    async addPhoto(accountId) {
      const mediaId = crypto.randomUUID();
      messages.photos.set(mediaId, accountId);
      return mediaId;
    },
    async removePhoto(mediaId) { messages.photos.delete(mediaId); },
    async hide(id, yes = true) { if (yes) hidden.add(id); else hidden.delete(id); },
    async addThing() {
      const id = crypto.randomUUID();
      things.add(id);
      return id;
    },
    async startClub(organiser, name = "Tuesday Tasters") { return rooms.start(organiser, name); },
    async enterClub(clubId, person) { rooms.enter(clubId, person); },
    async leaveClub(clubId, person, by = "self") { rooms.end(clubId, person, by); },
    async closeClub(clubId) { rooms.close(clubId); },
    async addPage(name = "Bodega Uno") { return pages.add(name); },
    async joinTeam(pageId, person, role = "writer") { pages.enter(pageId, person, role); },
    async leaveTeam(pageId, person) { pages.end(pageId, person); },
    async takePage(pageId) { pages.takeAway(pageId); },
    async openChat(from, to) {
      const [me, them] = [profileOf(from.memberId), profileOf(to.memberId)];
      // A fault here. The lane that asks gets INBOX_NOT_FOUND from the database.
      if (gone(me) || gone(them)) throw new Error("INBOX_NOT_FOUND");
      const newest = between(me, them).at(-1);
      const chat = newest?.sides.some((side) => side.joined && side.leftAt !== null) === false ? newest : start(me, them, true);
      bothSayYes(chat);
      return chat.chatId;
    },
    async notify({ to, by, kind, about = null, opens = null }) { notices.notify({ to: to.memberId, by: by?.memberId ?? null, kind, about, opens }); },
    async forgetNotice({ to, by, kind, about = null }) { notices.forget({ to: to.memberId, by: by?.memberId ?? null, kind, about }); },
    reader: (accountId) => ({
      run: (request) => settle(() => run(accountId, request)),
      read: <V extends InboxView>(query: Extract<InboxQuery, { view: V }>) => settle(() => read(accountId, query) as InboxRead<V>),
    }),
  };
}
