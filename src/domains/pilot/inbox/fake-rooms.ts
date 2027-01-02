import type { MessageRow, Messages } from "./fake-messages";
import type { People, Profile } from "./fake-people";
import { type Keyed, pair, refuse } from "./fake-tools";
import type { Joined } from "./fake-world";
import { INBOX_COUNT_MAX, type InboxRead, type Room, type RoomMessage } from "./port";
import { isKeptForReport, roomState, showsInRoom, wasThere } from "./rooms";

/** One stretch of time that a member id was in a club. `by` says who ended it: themselves, or anybody else. */
type Stay = { memberId: string; from: string; to: string | null; by: "self" | "others" | null };
type Club = { clubId: string; chatId: string; name: string; /** The one person who runs it here. */ organiser: string; closed: boolean; stays: Stay[] };
const DAY_MS = 86_400_000;

/** The rooms of `./fake`, by the rules of `./rooms`. It knows of a club what a room needs, and no more. */
export function createRooms({ now, moment, profileOf, nameOf, apart, blocked, withdrawn }: People, messages: Messages) {
  const clubs: Club[] = [];
  /** How far each person has read each room. */
  const marks = new Map<string, string>();
  const clubOf = (clubId: string) => clubs.find((club) => club.clubId === clubId) ?? refuse("INBOX_NOT_FOUND");
  const stayIn = ({ stays }: Club, memberId: string) => stays.find((stay) => stay.memberId === memberId && stay.to === null);

  /** The room as this person finds it, or null when it answers as one that isn't there. */
  function look(me: Profile, club: Club) {
    const stay = stayIn(club, me.memberId);
    const state = roomState({ access: "private", closed: club.closed, hidden: messages.hidden.has(club.clubId) }, stay ? "member" : "none");
    return stay && state ? { club, stay, state } : null;
  }
  type Found = NonNullable<ReturnType<typeof look>>;
  function find(me: Profile, is: (club: Club) => boolean): Found {
    const club = clubs.find(is);
    return (club && look(me, club)) ?? refuse("INBOX_NOT_FOUND");
  }
  const byChat = (me: Profile, chatId: string) => find(me, (club) => club.chatId === chatId);
  /** Oldest first: what this person finds in it. */
  function messagesIn(me: Profile, { club, stay }: Found): MessageRow[] {
    return messages.within(club.chatId).filter((row) => {
      const writer = profileOf(row.by), { blockedSince, muted } = apart(me, writer);
      return showsInRoom({ mine: row.by === me.memberId, before: row.at < stay.from, blocked: blockedSince !== null, muted, withdrawn: withdrawn(writer) });
    });
  }
  const shownTo = (me: Profile, row: MessageRow): RoomMessage => ({ ...messages.shownTo(me, row), by: nameOf(profileOf(row.by)) });
  function roomOf(me: Profile, found: Found): Room {
    const { club: { chatId, clubId, name }, stay, state } = found;
    const all = messagesIn(me, found), mark = marks.get(pair(chatId, me.memberId)) ?? "";
    const unread = all.filter((row) => row.by !== me.memberId && row.at > mark && !messages.isRemoved(row)).length;
    return { chatId, other: { state: "club", clubId, name }, state, at: all.at(-1)?.at ?? stay.from, unread: Math.min(unread, INBOX_COUNT_MAX) };
  }

  /** Whether `received` lists it: it was taken from this person, who was in the club when it was written. */
  function isReceived(me: Profile, club: Club, row: MessageRow): boolean {
    const daysAgo = (to: string | null) => (to === null ? null : Math.floor((now() - Date.parse(to)) / DAY_MS));
    const stay = club.stays.find(({ memberId, from, to }) => memberId === me.memberId && wasThere(row.at, [{ from, to, daysAgo: daysAgo(to) }]));
    if (!stay || messages.isRemoved(row)) return false;
    const writer = profileOf(row.by), { blockedSince, muted } = apart(me, writer);
    return isKeptForReport({
      mine: row.by === me.memberId, stay: stay.to === null ? "lasts" : stay.by === "self" ? "left" : "ended",
      blocked: blockedSince !== null || (writer.closed !== null && muted), withdrawn: withdrawn(writer), clubHidden: messages.hidden.has(club.clubId),
      afterBlock: blockedSince !== null && row.at > blockedSince,
    });
  }

  function enter(club: Club, { memberId }: Joined): void {
    // A fault here: Clubs lets nobody into a closed club, nor anybody with a block between them and who runs it.
    if (club.closed || blocked(profileOf(club.organiser), profileOf(memberId))) refuse("INBOX_NOT_FOUND");
    if (!stayIn(club, memberId)) club.stays = [...club.stays, { memberId, from: moment(), to: null, by: null }];
  }
  function end(club: Club, { memberId }: Pick<Joined, "memberId">, by: "self" | "others"): void {
    const stay = stayIn(club, memberId);
    if (stay) Object.assign(stay, { to: moment(), by });
  }

  return {
    roomOf, messagesIn, shownTo, byChat,
    has: (chatId: string) => clubs.some((club) => club.chatId === chatId),
    byClub: (me: Profile, clubId: string) => roomOf(me, find(me, (club) => club.clubId === clubId)),
    /** Those with something in them that this person finds. */
    rows: (me: Profile): Keyed<Room & { last: RoomMessage }>[] => clubs.flatMap((club) => {
      const found = look(me, club), last = found && messagesIn(me, found).at(-1);
      return found && last ? [{ key: pair(last.at, club.chatId), row: { ...roomOf(me, found), last: shownTo(me, last) } }] : [];
    }),
    received: (me: Profile): Keyed<InboxRead<"received">["rows"][number]>[] => clubs.flatMap((club) => messages.within(club.chatId).filter((row) => isReceived(me, club, row)).map((row) => {
      const writer = nameOf(profileOf(row.by));
      return { key: pair(row.at, row.messageId), row: { messageId: row.messageId, at: row.at, memberId: writer.state === "former" ? null : writer.memberId } };
    })),
    /** Whether the mark moved. */
    see(me: Profile, chatId: string, messageId: string): boolean {
      const { at } = messagesIn(me, byChat(me, chatId)).find((row) => row.messageId === messageId) ?? refuse("INBOX_NOT_FOUND");
      const key = pair(chatId, me.memberId);
      if (at <= (marks.get(key) ?? "")) return false;
      marks.set(key, at);
      return true;
    },

    /* What happens in the club. */
    start(organiser: Joined, name: string): string {
      const club: Club = { clubId: crypto.randomUUID(), chatId: crypto.randomUUID(), name, organiser: organiser.memberId, closed: false, stays: [] };
      clubs.push(club);
      enter(club, organiser);
      return club.clubId;
    },
    enter: (clubId: string, person: Joined) => enter(clubOf(clubId), person),
    end: (clubId: string, person: Joined, by: "self" | "others") => end(clubOf(clubId), person, by),
    close(clubId: string): void { clubOf(clubId).closed = true; },
    /**
     * Somebody in a club can't stay with a block between them and who runs it, be it open or closed. Who has left a closed club
     * runs it no more. A block counts by person, also one on an id they had before.
     */
    block(one: Joined, other: Joined): void {
      for (const club of clubs) for (const [runs, goes] of [[one, other], [other, one]]) {
        const organiser = profileOf(club.organiser), runsIt = stayIn(club, club.organiser) && organiser.accountId === runs.accountId;
        const stay = club.stays.find(({ memberId, to }) => to === null && profileOf(memberId).accountId === goes.accountId);
        if (stay && runsIt) end(club, stay, "others");
      }
    },
    /** With a profile its places go too. A club has one organiser here, so without them it closes. */
    closeProfile(profile: Profile): void {
      for (const club of clubs) {
        end(club, profile, "self");
        if (club.organiser === profile.memberId) club.closed = true;
      }
    },
  };
}
