import type { Audience } from "@/domains/pilot/people/port";
import { actRefusal } from "@/domains/pilot/safety/port";
import type { NamedWine } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { createNotices } from "./fake-notices";
import { HOUR, type Keyed, pageOf, pair, put, refuse, settle } from "./fake-tools";
import type { InboxWorld, Standing } from "./fake-world";
import {
  chatState, INBOX_COUNT_MAX, INBOX_HOURLY_ALLOWANCES, INBOX_RECEIVED_DAYS, inboxQuerySchema, inboxRequestSchema, isInboxRefusal, nextMessage,
  type Chat, type ChatState, type InboxCommand, type InboxQuery, type InboxRead,
  type InboxResult, type InboxView, type Message, type NextMessage, type Side,
} from "./port";

export type { InboxWorld, Joined } from "./fake-world";

/**
 * The inbox port in memory, for tests and local screens until the tables exist. It follows the rules that `port.ts` gives the
 * database, holds invented people only, and forgets everything when the process ends. It is never a production adapter.
 */

/** `closed`: whether consent was withdrawn then. A later profile of the same account doesn't change that. */
type Profile = { memberId: string; accountId: string; handle: string; displayName: string; audience: Audience; closed: { withdrawn: boolean } | null };
type Account = Standing & { accountId: string; answers: Map<string, { asked: string; result: InboxResult }>; uses: { action: string; micros: number }[] };
type ChatRow = { chatId: string; at: string; sides: { memberId: string; joined: boolean; leftAt: string | null; seen: string }[] };
type MessageRow = {
  messageId: string; chatId: string; by: string; at: string; deleted: boolean; text: string | null;
  wine: { wineId: string; editionId: string | null } | null; photos: { mediaId: string; description: string | null }[];
};
type Command<K extends InboxCommand["kind"]> = Extract<InboxCommand, { kind: K }>;
export function createInboxWorld(clock: () => number = Date.now): InboxWorld {
  let ahead = 0;
  const now = () => clock() + ahead;
  const accounts = new Map<string, Account>();
  const profiles = new Map<string, Profile>();
  const [follows, blocks, mutes, hidden, things] = Array.from({ length: 5 }, () => new Set<string>());
  const wines = new Map<string, NamedWine>();
  const photos = new Map</* the photo */ string, /* its account */ string>();
  const chats: ChatRow[] = [];
  const messages: MessageRow[] = [];
  let [switchedOn, last] = [true, 0];

  /** UTC with six decimals, and later than every one before it. */
  function moment(): string {
    last = Math.max(now() * 1000, last + 1);
    return new Date(Math.floor(last / 1000)).toISOString().replace("Z", `${String(last % 1000).padStart(3, "0")}Z`);
  }

  const profileOf = (memberId: string) => profiles.get(memberId) ?? refuse("INBOX_NOT_FOUND");
  const accountOf = (profile: Profile) => accounts.get(profile.accountId) ?? refuse("SETUP_AUTH_REQUIRED");
  const joined = (accountId: string) => [...profiles.values()].find((profile) => profile.accountId === accountId && profile.closed === null) ?? refuse("PEOPLE_NOT_JOINED");
  const withdrawn = (profile: Profile) => profile.closed?.withdrawn ?? accountOf(profile).consent === "withdrawn";
  /** This member id is not joined: for good, or while the account is turned off. */
  const gone = (profile: Profile) => profile.closed !== null || accountOf(profile).turnedOff;
  const blocked = (one: Profile, other: Profile) => [one, other].every(({ closed }) => closed === null) && [[one, other], [other, one]].some(([by, of]) => blocks.has(pair(by.accountId, of.accountId)));
  const muted = (by: Profile, of: Profile) => mutes.has(pair(by.accountId, of.accountId));
  function nameOf(profile: Profile): Chat["other"] {
    if (gone(profile)) return { state: "former" };
    const { memberId, handle, displayName } = profile;
    return accountOf(profile).nameHidden || withdrawn(profile) ? { state: "hidden", memberId } : { state: "member", memberId, handle, displayName };
  }
  const canOpen = (profile: Profile) => profile.audience !== "only_me" && nameOf(profile).state === "member";
  /** Somebody who has not said yes keeps their name to those who can open their page. */
  const nameFor = (them: Profile, saidYes: boolean): Chat["other"] => (saidYes || gone(them) || canOpen(them) ? nameOf(them) : { state: "hidden", memberId: them.memberId });
  const notices = createNotices({
    moment, canSee: (id) => things.has(id) && !hidden.has(id), isOpen: (memberId) => profileOf(memberId).closed === null, nameOf: (memberId) => nameOf(profileOf(memberId)),
    reaches: (by, to) => !blocked(profileOf(by), profileOf(to)) && !muted(profileOf(to), profileOf(by)),
  });

  const between = (one: Profile, other: Profile) => chats.filter(({ sides }) => [one, other].every(({ memberId }) => sides.some((side) => side.memberId === memberId)));
  const followsNow = (them: Profile, me: Profile) => follows.has(pair(them.memberId, me.memberId));
  const sideOf = ({ joined: yes, leftAt }: ChatRow["sides"][number]): Side => ({ joined: yes, left: leftAt !== null });

  /** One chat as one of its two people finds it, or null for anybody else. */
  function look(me: Profile, chat: ChatRow | undefined) {
    const mine = chat?.sides.find((side) => side.memberId === me.memberId);
    const other = chat?.sides.find((side) => side.memberId !== me.memberId);
    if (!chat || !mine || !other) return null;
    const them = profileOf(other.memberId);
    const isThere = mine.joined || messages.some((row) => row.chatId === chat.chatId && !isRemoved(row));
    const state = isThere ? chatState({ mine: sideOf(mine), other: sideOf(other), blocked: blocked(me, them), unreachable: gone(them) || withdrawn(them) }) : null;
    const takenBack = messages.every((row) => row.chatId !== chat.chatId || row.by !== me.memberId || row.deleted);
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
    messages.filter((row) => row.chatId === chatId && (row.by === me.memberId || !withdrawn(profileOf(row.by))));
  const isRemoved = (row: MessageRow) => row.deleted || hidden.has(row.messageId);
  const wineAt = ({ wineId, editionId }: NonNullable<MessageRow["wine"]>) => (hidden.has(wineId) ? null : wines.get(pair(wineId, editionId ?? "")) ?? null);
  function messageOf(me: Profile, row: MessageRow): Message {
    const wrote = { messageId: row.messageId, mine: row.by === me.memberId, at: row.at };
    if (isRemoved(row)) return { ...wrote, state: "removed" };
    const shown = row.photos.filter(({ mediaId }) => photos.has(mediaId)).map((photo) => ({ ...photo, width: 800, height: 600 }));
    return { ...wrote, state: "shown", text: row.text, wine: row.wine && wineAt(row.wine), photos: shown };
  }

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
      return [{ key: pair(found.chat.at, found.chat.chatId), row: { ...chatOf(me, found), last: newest ? messageOf(me, newest) : null } }];
    });
  }
  const noticeRows = (me: Profile) => notices.listFor(me.memberId).map((row) => ({ key: pair(row.at, row.noticeId), row }));
  function receivedRows(me: Profile): Keyed<InboxRead<"received">["rows"][number]>[] {
    const from = new Date(now() - (INBOX_RECEIVED_DAYS * 24 * HOUR) / 1000).toISOString();
    return messages.flatMap((row) => {
      const found = look(me, chats.find(({ chatId }) => chatId === row.chatId));
      if (!found || row.by === me.memberId || isRemoved(row) || row.at < from || (found.mine.leftAt !== null && row.at > found.mine.leftAt)) return [];
      // Another view shows it.
      if (found.state !== null && !withdrawn(found.them)) return [];
      return [{ key: pair(row.at, row.messageId), row: { messageId: row.messageId, at: row.at, memberId: gone(found.them) ? null : found.them.memberId } }];
    });
  }

  /** `assert_standing`: who the person is, and nothing about anybody else. */
  function assertStanding(me: Profile): void {
    const { ageConfirmed, consent, suspended } = accountOf(me);
    const refusal = actRefusal({ signedIn: true, joined: true, ageConfirmed, consented: consent === "given", suspended, switchedOn: true, underAllowance: true });
    if (refusal !== null) refuse(isInboxRefusal(refusal) ? refusal : "INBOX_REQUEST_INVALID");
  }
  /** `assert_can_act`. The answer records the use, once nothing else can refuse. */
  function assertCanAct(me: Profile, action: keyof typeof INBOX_HOURLY_ALLOWANCES): () => void {
    const account = accountOf(me);
    const micros = Math.max(now() * 1000, last);
    account.uses = account.uses.filter((use) => use.micros > micros - HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: true, ageConfirmed: account.ageConfirmed, consented: account.consent === "given", suspended: account.suspended,
      switchedOn: switchedOn || action === "accept_chat", underAllowance: account.uses.filter((use) => use.action === action).length < INBOX_HOURLY_ALLOWANCES[action],
    });
    if (refusal !== null) return isInboxRefusal(refusal) ? refuse(refusal) : refuse("INBOX_REQUEST_INVALID");
    return () => { account.uses = [...account.uses, { action, micros }]; };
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
    return { them, found, next: nextAfter(found, followsNow(them, me)) };
  }
  /** The same for a message into a chat that the writer has open. */
  function within(me: Profile, chatId: string): Reached {
    const found = chatFor(me, chatId);
    if (found.state === "closed") refuse("INBOX_CLOSED");
    return { them: found.them, found, next: nextAfter(found, followsNow(found.them, me)) };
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

  function send(me: Profile, { to, text, wine, photos: attached }: Command<"send">) {
    if (to.kind !== "chat" && to.from !== me.memberId) refuse("INBOX_PROFILE_CHANGED");
    assertStanding(me);
    if (!switchedOn) refuse("SAFETY_NOT_OPEN");
    const reached = to.kind === "member" ? reach(me, to.memberId) : to.kind === "chat" ? within(me, to.chatId) : refuse("INBOX_NOT_FOUND");
    const { them, found, next } = reached;
    if (next === "wait") refuse("INBOX_REQUEST_WAITS");
    const asks = next === "new_request" || next === "same_request";
    assertCanOpen(reached);
    const spend = assertCanAct(me, asks ? "message_request" : "message");
    if (asks && attached.length > 0) refuse("INBOX_PHOTOS_LATER");
    if (attached.some(({ mediaId }) => photos.get(mediaId) !== me.accountId)) refuse("MEDIA_NOT_FOUND");
    if (wine && !wineAt(wine)) refuse("INBOX_WINE_NOT_FOUND");
    spend();
    const chat = found && (next === "same_chat" || next === "same_request") ? found.chat : start(me, them, next === "new_chat", found);
    if (next === "same_chat") bothSayYes(chat);
    chat.at = moment();
    const message = { messageId: crypto.randomUUID(), chatId: chat.chatId, by: me.memberId, at: chat.at, deleted: false, text, wine, photos: attached };
    messages.push(message);
    return { kind: "send" as const, chatId: chat.chatId, messageId: message.messageId, at: chat.at, state: asks ? "waiting" as const : "open" as const };
  }

  /** The rest answer whether they changed something. */
  function remove(accountId: string, { messageId }: Command<"delete">): boolean {
    const row = messages.find((message) => message.messageId === messageId && profileOf(message.by).accountId === accountId) ?? refuse("INBOX_NOT_FOUND");
    if (row.deleted) return false;
    const had = row.photos;
    Object.assign(row, { deleted: true, text: null, wine: null, photos: [] });
    // A photo that loses its last use is deleted.
    for (const { mediaId } of had) if (!messages.some((message) => message.photos.some((photo) => photo.mediaId === mediaId))) photos.delete(mediaId);
    return true;
  }
  function leave(me: Profile, { chatId, onlyRequest }: Command<"leave">): boolean {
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
    const { chat, mine, other } = chatFor(me, chatId);
    const { at } = messagesIn(me, chat).find((row) => row.messageId === messageId) ?? refuse("INBOX_NOT_FOUND");
    if (!mine.joined || !other.joined || at <= mine.seen) return false;
    mine.seen = at;
    return true;
  }

  function signedIn(accountId: string | null, shown = accountId): Account {
    const account = accounts.get(accountId ?? "") ?? refuse("SETUP_AUTH_REQUIRED");
    if (shown !== accountId) refuse(ACCOUNT_CHANGED);
    return account.turnedOff ? refuse("SETUP_ACTOR_DISABLED") : account;
  }

  /** `me` is null for `delete` alone, which asks for no membership. */
  function act(account: Account, me: Profile | null, command: InboxCommand) {
    const outcome = (done: boolean) => ({ outcome: done ? "done" as const : "unchanged" as const });
    if (command.kind === "delete") return { ...command, ...outcome(remove(account.accountId, command)) };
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
    const result: InboxResult = { version: 1, operationKey, replayed: false, ...act(account, me, command) };
    if (command.kind !== "seen" && command.kind !== "notices_seen") account.answers.set(operationKey, { asked, result });
    return result;
  }

  function read(accountId: string | null, sent: unknown): InboxRead<InboxView> {
    const account = signedIn(accountId);
    const { data: query } = inboxQuerySchema.safeParse(sent);
    if (!query) return refuse("INBOX_REQUEST_INVALID");
    const answered = { version: 1 as const, accountId: account.accountId };
    if (query.view === "records") {
      const own = messages.filter((row) => !row.deleted && profileOf(row.by).accountId === account.accountId).map(({ messageId, chatId, at, text, wine, photos: had }) =>
        ({ key: pair(at, messageId), row: { messageId, chatId, at, text, wine, photoIds: had.filter(({ mediaId }) => photos.has(mediaId)).map(({ mediaId }) => mediaId) } }));
      const { rows, next } = pageOf(own, query.after, "oldest");
      return { ...answered, view: "records", messages: rows, next };
    }
    const me = joined(account.accountId);
    if (!account.ageConfirmed) refuse("PEOPLE_AGE_NEEDED");
    switch (query.view) {
      case "counts": {
        const [unread, requests, fresh] = [chatRows(me, "chats").filter(({ row }) => row.unread > 0), chatRows(me, "requests"), noticeRows(me).filter(({ row }) => row.isNew)]
          .map((rows) => Math.min(rows.length, INBOX_COUNT_MAX));
        return { ...answered, view: "counts", me: me.memberId, chats: unread, requests, notices: fresh };
      }
      case "chats": return { ...answered, view: "chats", ...pageOf(chatRows(me, "chats"), query.after, "newest") };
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
      case "room": return refuse("INBOX_NOT_FOUND");
      case "chat": {
        const found = chatFor(me, query.id);
        const { chat, mine, other, them } = found;
        const all = messagesIn(me, chat);
        const { rows, next } = pageOf(all.map((row) => ({ key: pair(row.at, row.messageId), row: messageOf(me, row) })), query.before, "newest");
        const marks = mine.joined && other.joined && nameOf(them).state === "member";
        const seenByOther = marks ? all.findLast((row) => row.by === me.memberId && row.at <= other.seen)?.messageId ?? null : null;
        return { ...answered, view: "chat", me: me.memberId, chat: chatOf(me, found), messages: rows.reverse(), next, seenByOther };
      }
    }
  }

  async function addAccount(accountId: string = crypto.randomUUID()): Promise<string> {
    accounts.set(accountId, { accountId, ageConfirmed: true, consent: "given", suspended: false, nameHidden: false, turnedOff: false, answers: new Map(), uses: [] });
    return accountId;
  }

  return {
    addAccount,
    async join({ accountId = crypto.randomUUID(), handle, displayName, audience = "members" } = {}) {
      if (!accounts.has(accountId)) await addAccount(accountId);
      // Joining asks for both. A moderator had hidden the name of the profile before.
      Object.assign(accounts.get(accountId) ?? {}, { ageConfirmed: true, consent: "given", nameHidden: false });
      const memberId = crypto.randomUUID();
      const name = handle ?? `m_${memberId.slice(0, 8)}`;
      profiles.set(memberId, { memberId, accountId, handle: name, displayName: displayName ?? `Name of ${name}`, audience, closed: null });
      return { accountId, memberId };
    },
    async set(accountId, change) { Object.assign(accounts.get(accountId) ?? refuse("SETUP_AUTH_REQUIRED"), change); },
    async setAudience({ memberId }, audience) { profileOf(memberId).audience = audience; },
    async close(accountId) {
      const [profile, at] = [joined(accountId), moment()];
      for (const { sides } of chats) {
        const [mine, other] = [sides.find(({ memberId }) => memberId === profile.memberId), sides.find(({ memberId }) => memberId !== profile.memberId)];
        if (!mine || !other) continue;
        // Somebody on either side of a block has left it too, so that no later unblock brings it back.
        for (const side of blocked(profile, profileOf(other.memberId)) ? [mine, other] : [mine]) side.leftAt ??= at;
      }
      profile.closed = { withdrawn: withdrawn(profile) };
      for (const key of follows) if (key.includes(profile.memberId)) follows.delete(key);
      accountOf(profile).answers.clear();
      notices.close(profile.memberId);
    },
    async follow(from, to, yes = true) { put(follows, pair(from.memberId, to.memberId), yes === true); },
    async block(by, of, yes = true) {
      put(blocks, pair(by.accountId, of.accountId), yes);
      if (yes) for (const key of [pair(by.memberId, of.memberId), pair(of.memberId, by.memberId)]) follows.delete(key);
    },
    async mute(by, of, yes = true) { put(mutes, pair(by.accountId, of.accountId), yes); },
    async addWine({ producer = "Clos Exemple", name = "Les Terrasses", vintage = 2019, style = "red" } = {}) {
      const [wineId, editionId] = [crypto.randomUUID(), crypto.randomUUID()];
      wines.set(pair(wineId, editionId), { wineId, editionId, producer, name, vintage, style });
      wines.set(pair(wineId, ""), { wineId, editionId: null, producer, name, vintage: null, style });
      return { wineId, editionId };
    },
    async addPhoto(accountId) {
      const mediaId = crypto.randomUUID();
      photos.set(mediaId, accountId);
      return mediaId;
    },
    async removePhoto(mediaId) { photos.delete(mediaId); },
    async hide(id, yes = true) { put(hidden, id, yes); },
    async addThing() {
      const id = crypto.randomUUID();
      things.add(id);
      return id;
    },
    async switchOn(on) { switchedOn = on; },
    async later(hours) { ahead += hours * 3_600_000; },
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
