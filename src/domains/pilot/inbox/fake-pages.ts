import { producerNameKey, type PageName, type ProducerRole } from "@/domains/pilot/producers/port";

import type { MessageRow, Messages } from "./fake-messages";
import type { People, Profile } from "./fake-people";
import { type Keyed, pageOf, pair, refuse } from "./fake-tools";
import type { Joined } from "./fake-world";
import { closedRefusal, isKeptFromPage, personsPageChat, teamsPageChat, type PageChatFacts, type PageChatState } from "./pages";
import { INBOX_COUNT_MAX, type InboxCommand, type InboxRead, type Message, type OwnPage, type PageChat, type TeamChat, type TeamMessage } from "./port";

/** A place on a team belongs to a member id, and keeps its start and its end. */
type Place = { memberId: string; role: ProducerRole; from: string; to: string | null };
type Team = { places: Place[]; /** A moderator found that its claim was false. */ isFalse: boolean };
type Page = { pageId: string; name: string; /** The last one runs it, while somebody is on it. */ teams: Team[] };
type ChatRow = {
  chatId: string; page: Page; team: Team; /** A member id. */ person: string; at: string; leftAt: string | null;
  /** How far the person has seen it, and how far anybody on the team has. */ seen: string; teamSeen: string;
};
type Send = Extract<InboxCommand, { kind: "send" }>;
type Received = InboxRead<"received">["rows"][number];
/** A chat as one of its two sides finds it. */
type Found<S extends "person" | "team"> = { side: S; chat: ChatRow; state: PageChatState };
type Either = Found<"person"> | Found<"team">;

/** The chats with producers' pages of `./fake`, by the rules of `./pages`. It knows of a page what a chat needs, and no more. */
export function createPages(people: People, messages: Messages) {
  const { moment, profileOf, accountOf, nameOf, gone, apart, withdrawnSince, assertCanAct } = people;
  const pages: Page[] = [];
  const chats: ChatRow[] = [];

  const isOpen = ({ to }: Place) => to === null;
  const pageAt = (pageId: string) => pages.find((page) => page.pageId === pageId) ?? refuse("PRODUCER_NOT_FOUND");
  const isHidden = ({ pageId }: Page) => messages.hidden.has(pageId);
  /** `page_team`: who runs the page now. */
  function teamOf({ teams }: Page): Team | null {
    const team = teams.at(-1);
    return team?.places.some(isOpen) ? team : null;
  }
  /** By person, under whichever member id. Only an open profile has a place. */
  const placeOf = (page: Page, { accountId }: { accountId: string }) =>
    teamOf(page)?.places.find((place) => isOpen(place) && profileOf(place.memberId).accountId === accountId) ?? null;
  const nameFor = (page: Page): PageName => (isHidden(page) ? { state: "hidden_page", pageId: page.pageId } : { state: "page", pageId: page.pageId, name: page.name });
  const sortOf = ({ name, pageId }: Page) => `${producerNameKey(name)}\u0000${pageId}`;
  const ownPage = (page: Page): OwnPage => ({ pageId: page.pageId, name: page.name, hidden: isHidden(page) });
  /** `page_shows`: whether the person who wrote sees what this team answered. While the page is hidden its team still does, and they can be on it by now. */
  function shows({ page, team, person }: ChatRow) {
    const them = profileOf(person);
    return !team.isFalse && (!isHidden(page) || (placeOf(page, them) !== null && !accountOf(them).suspended));
  }

  const within = ({ chatId }: ChatRow) => messages.within(chatId);
  const isAnswer = ({ person }: ChatRow, row: MessageRow) => row.by !== person;
  function factsOf(chat: ChatRow): PageChatFacts {
    const person = profileOf(chat.person), rows = within(chat), withdrawn = withdrawnSince(person) !== null;
    return {
      sameTeam: teamOf(chat.page) === chat.team, hidden: isHidden(chat.page), left: chat.leftAt !== null || person.closed !== null,
      unreachable: gone(person) || withdrawn, joinedTeam: placeOf(chat.page, person) !== null,
      answered: rows.some((row) => isAnswer(chat, row)), readable: !withdrawn && rows.some((row) => !isAnswer(chat, row) && !messages.isRemoved(row)),
    };
  }

  function asPerson(me: Profile, chat: ChatRow): Found<"person"> | null {
    const state = chat.person === me.memberId ? personsPageChat(factsOf(chat)) : null;
    return state && { side: "person", chat, state };
  }
  function readerOf(me: Profile, { page, person }: ChatRow) {
    const them = profileOf(person);
    return { role: placeOf(page, me)?.role ?? null, isPerson: them.accountId === me.accountId, blocked: apart(me, them).blockedSince !== null };
  }
  function asTeam(me: Profile, chat: ChatRow): Found<"team"> | null {
    const state = teamsPageChat(factsOf(chat), readerOf(me, chat));
    return state && { side: "team", chat, state };
  }
  const chatAt = (chatId: string) => chats.find((chat) => chat.chatId === chatId) ?? refuse("INBOX_NOT_FOUND");
  /** For a read or a mark. Somebody who is suspended reads nothing of a team. */
  function find(me: Profile, chatId: string): Either {
    const chat = chatAt(chatId), found = asPerson(me, chat) ?? asTeam(me, chat) ?? refuse("INBOX_NOT_FOUND");
    return found.side === "team" && accountOf(me).suspended ? refuse("SAFETY_SUSPENDED") : found;
  }

  const isTaken = (chat: ChatRow, row: MessageRow) => isAnswer(chat, row) && !shows(chat);
  /** Oldest first. To the team, nothing of a person who withdrew consent. */
  const messagesIn = ({ side, chat }: Either) => within(chat).filter((row) => side === "person" || isAnswer(chat, row) || withdrawnSince(profileOf(chat.person)) === null);
  /** An answer stands whatever became of its writer. Only its photos go by what their owner consents to now, and stay for the owner, under any profile. */
  function shownTo(me: Profile, row: MessageRow): Message {
    const shown = messages.shownTo(me, row), owner = profileOf(row.by);
    return shown.state === "shown" && owner.accountId !== me.accountId && accountOf(owner).consent === "withdrawn" ? { ...shown, photos: [] } : shown;
  }
  function toPerson(me: Profile, chat: ChatRow, row: MessageRow): Message {
    const { messageId, mine, at, ...rest } = shownTo(me, row);
    return isTaken(chat, row) || rest.state === "removed" ? { messageId, mine, at, state: "removed" } : { messageId, mine, at, ...rest };
  }
  const toTeam = (me: Profile, chat: ChatRow, row: MessageRow): TeamMessage => ({ ...shownTo(me, row), by: isAnswer(chat, row) ? nameOf(profileOf(row.by)) : null });

  function unreadOf(me: Profile, found: Either): number {
    const { side, chat } = found, mark = side === "team" ? chat.teamSeen : chat.seen;
    if (side === "team" && apart(me, profileOf(chat.person)).muted) return 0;
    const counts = (row: MessageRow) => (side === "person" ? isAnswer(chat, row) && !isTaken(chat, row) : !isAnswer(chat, row)) && row.at > mark && !messages.isRemoved(row);
    return Math.min(messagesIn(found).filter(counts).length, INBOX_COUNT_MAX);
  }
  const headOf = (me: Profile, found: Either) => ({ chatId: found.chat.chatId, state: found.state, at: found.chat.at, unread: unreadOf(me, found) });
  const pageChat = (me: Profile, found: Found<"person">): PageChat => ({ ...headOf(me, found), other: nameFor(found.chat.page) });
  const teamChat = (me: Profile, found: Found<"team">): TeamChat => ({ ...headOf(me, found), other: nameOf(profileOf(found.chat.person)), as: ownPage(found.chat.page) });

  /** What one of the team has in the list of a page. */
  const teamList = (me: Profile, page: Page) => chats.filter((chat) => chat.page === page).flatMap((chat) => {
    const found = asTeam(me, chat);
    return found && (factsOf(chat).answered || !apart(me, profileOf(chat.person)).muted) ? [found] : [];
  });

  /** What a message to a page reaches: the page, its team, and the chat that goes on. */
  function reach(me: Profile, pageId: string) {
    const page = pageAt(pageId);
    if (isHidden(page)) refuse("PRODUCER_NOT_FOUND");
    const team = teamOf(page) ?? refuse("PRODUCER_NO_TEAM");
    if (placeOf(page, me)) refuse("INBOX_SELF");
    const newest = chats.filter((chat) => chat.page === page).flatMap((chat) => asPerson(me, chat) ?? []).at(-1);
    return { page, team, going: newest && newest.state !== "closed" ? newest : null };
  }

  function receivedOf(me: Profile, chat: ChatRow, row: MessageRow): Received | null {
    const { messageId, at } = row;
    if (messages.isRemoved(row)) return null;
    if (chat.person === me.memberId) {
      return isAnswer(chat, row) && isKeptFromPage({ reader: "person", left: chat.leftAt !== null, taken: !shows(chat) }) ? { messageId, at, memberId: null, page: nameFor(chat.page) } : null;
    }
    const person = profileOf(chat.person), place = placeOf(chat.page, me), gaveUp = withdrawnSince(person);
    const ends = [apart(me, person).blockedSince, gaveUp].filter((since) => since !== null);
    const hadIt = place !== null && ends.every((since) => at < since && place.from < since);
    const facts = { ...readerOf(me, chat), sameTeam: teamOf(chat.page) === chat.team, suspended: accountOf(me).suspended, withdrawn: gaveUp !== null, hadIt };
    return !isAnswer(chat, row) && isKeptFromPage({ reader: "team", ...facts }) ? { messageId, at, memberId: gone(person) ? null : person.memberId } : null;
  }

  function write(me: Profile, chat: ChatRow, command: Send, asPage: boolean): MessageRow {
    chat.at = moment();
    return messages.add(me, chat.chatId, chat.at, command, asPage);
  }
  /** The person writes: to the page, or in a chat that they have open. */
  function writeTo(me: Profile, command: Send, chat: () => ChatRow, isAnswered: boolean) {
    const spend = assertCanAct(me, isAnswered ? "message" : "message_request");
    if (!isAnswered && command.photos.length > 0) refuse("INBOX_PHOTOS_LATER");
    messages.assertCanHold(me, command);
    spend();
    return { row: write(me, chat(), command, false), state: isAnswered ? "open" as const : "waiting" as const };
  }
  function writeAs(me: Profile, command: Send, { chat, state }: Found<"team">) {
    if (state === "closed") refuse(closedRefusal(factsOf(chat), "team"));
    const spend = assertCanAct(me, "message");
    messages.assertCanHold(me, command, true);
    spend();
    return { row: write(me, chat, command, true), state: "open" as const };
  }
  function start(me: Profile, page: Page, team: Team): ChatRow {
    const chat = { chatId: crypto.randomUUID(), page, team, person: me.memberId, at: "", leftAt: null, seen: "", teamSeen: "" };
    chats.push(chat);
    return chat;
  }

  /** When the last manager goes, the team ends, and every other place on it. */
  function endPlace(page: Page, memberId: string): void {
    const team = teamOf(page), place = team?.places.find((one) => isOpen(one) && one.memberId === memberId);
    if (!team || !place) return;
    place.to = moment();
    if (!team.places.some((one) => isOpen(one) && one.role === "manager")) for (const one of team.places) one.to ??= place.to;
  }

  return {
    has: (chatId: string) => chats.some((chat) => chat.chatId === chatId),
    /** The caller has asked for the writer's profile, their standing and the switch of messages. */
    send(me: Profile, command: Send) {
      const { to } = command;
      if (!people.isOn("producer_page")) refuse("SAFETY_NOT_OPEN");
      if (to.kind === "page") {
        const { page, team, going } = reach(me, to.pageId);
        return writeTo(me, command, () => going?.chat ?? start(me, page, team), going?.state === "open");
      }
      if (to.kind === "member") return refuse("INBOX_NOT_FOUND");
      const chat = chatAt(to.chatId);
      if (to.kind === "as_page") return writeAs(me, command, asTeam(me, chat) ?? refuse("INBOX_NOT_FOUND"));
      const found = asPerson(me, chat) ?? refuse("INBOX_NOT_FOUND");
      if (found.state === "closed") refuse(closedRefusal(factsOf(chat), "person"));
      return writeTo(me, command, () => chat, found.state === "open");
    },
    /** For the person alone. Whether it changed something. */
    leave(me: Profile, chatId: string, onlyRequest: boolean): boolean {
      const chat = chatAt(chatId);
      if (chat.person !== me.memberId) refuse("INBOX_NOT_FOUND");
      if (chat.leftAt !== null) return false;
      if (onlyRequest) refuse("INBOX_ANSWERED");
      chat.leftAt = moment();
      return true;
    },
    /** Whether the mark moved. The team has one for all. */
    see(me: Profile, chatId: string, messageId: string): boolean {
      const found = find(me, chatId), mark = found.side === "team" ? "teamSeen" : "seen";
      const { at } = messagesIn(found).find((row) => row.messageId === messageId) ?? refuse("INBOX_NOT_FOUND");
      if (at <= found.chat[mark]) return false;
      found.chat[mark] = at;
      return true;
    },

    /** One page of a chat, oldest first. */
    read(me: Profile, chatId: string, before: string | undefined) {
      const found = find(me, chatId), { chat } = found;
      const { rows, next } = pageOf(messagesIn(found).map((row) => ({ key: pair(row.at, row.messageId), row })), before, "newest");
      rows.reverse();
      if (found.side === "person") return { chat: pageChat(me, found), messages: rows.map((row) => toPerson(me, chat, row)), next, seenByOther: null };
      const isNamed = nameOf(profileOf(chat.person)).state === "member";
      const seenByOther = isNamed ? within(chat).findLast((row) => isAnswer(chat, row) && row.at <= chat.seen)?.messageId ?? null : null;
      return { chat: teamChat(me, found), messages: rows.map((row) => toTeam(me, chat, row)), next, seenByOther };
    },
    /** The person's own, between their other chats. What they wrote is always there, so each has a last message. */
    rows: (me: Profile): Keyed<PageChat & { last: Message }>[] => chats.flatMap((chat) => {
      const found = asPerson(me, chat), last = within(chat).at(-1);
      return found && last ? [{ key: pair(chat.at, chat.chatId), row: { ...pageChat(me, found), last: toPerson(me, chat, last) } }] : [];
    }),
    counts: (me: Profile) => (accountOf(me).suspended ? [] : pages.filter((page) => placeOf(page, me)).sort((one, other) => (sortOf(one) < sortOf(other) ? -1 : 1)).map((page) =>
      ({ ...ownPage(page), chats: Math.min(teamList(me, page).filter((found) => unreadOf(me, found) > 0).length, INBOX_COUNT_MAX) }))),
    received: (me: Profile): Keyed<Received>[] => chats.flatMap((chat) => within(chat).flatMap((message) => {
      const row = receivedOf(me, chat, message);
      return row ? [{ key: pair(row.at, row.messageId), row }] : [];
    })),
    /** Before writing to a page. */
    withPage(me: Profile, pageId: string) {
      const { page, going } = reach(me, pageId);
      const message = going?.state === "open" ? "at_once" as const : "as_request" as const;
      return { from: me.memberId, other: { state: "page" as const, pageId, name: page.name }, chatId: going?.chat.chatId ?? null, message };
    },
    /** The chats of a page, for its team. */
    ofPage(me: Profile, pageId: string, after: string | undefined) {
      if (accountOf(me).suspended) refuse("SAFETY_SUSPENDED");
      const page = pageAt(pageId);
      if (!placeOf(page, me)) refuse(isHidden(page) ? "PRODUCER_NOT_FOUND" : "PRODUCER_NOT_ON_TEAM");
      const all = teamList(me, page).flatMap((found) => {
        const last = messagesIn(found).at(-1);
        return last ? [{ key: pair(found.chat.at, found.chat.chatId), row: { ...headOf(me, found), other: nameOf(profileOf(found.chat.person)), last: toTeam(me, found.chat, last) } }] : [];
      });
      return { me: me.memberId, as: ownPage(page), ...pageOf(all, after, "newest") };
    },

    /* What happens to the page and its team. */
    add(name: string): string {
      const pageId = crypto.randomUUID();
      pages.push({ pageId, name, teams: [] });
      return pageId;
    },
    /** Without a team this is an accepted claim: the first one on a team is its manager. */
    enter(pageId: string, { memberId, accountId }: Joined, role: ProducerRole): void {
      const page = pageAt(pageId), team = teamOf(page);
      if (placeOf(page, { accountId })) return;
      const place = { memberId, role: team ? role : "manager" as const, from: moment(), to: null };
      if (team) team.places.push(place);
      else page.teams.push({ places: [place], isFalse: false });
    },
    end(pageId: string, { memberId }: Joined): void { endPlace(pageAt(pageId), memberId); },
    /** A moderator finds that the claim of the newest team was false, also after that team ended. */
    takeAway(pageId: string): void {
      const team = pageAt(pageId).teams.at(-1), at = moment();
      if (!team) return;
      team.isFalse = true;
      for (const place of team.places) place.to ??= at;
    },
    /** With a profile its places go. Its chats say nothing of it: that is read from the profile. */
    closeProfile({ memberId }: Profile): void { for (const page of pages) endPlace(page, memberId); },
  };
}
