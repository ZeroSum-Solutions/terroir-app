import type { Audience } from "@/domains/pilot/people/port";
import type { ProducerRole } from "@/domains/pilot/producers/port";
import type { ItemKind } from "@/domains/pilot/safety/port";
import type { NamedWine } from "@/domains/pilot/wines/port";

import type { InboxPort, NoticeKind } from "./port";

export type Standing = { ageConfirmed: boolean; consent: "given" | "outdated" | "withdrawn"; suspended: boolean; nameHidden: boolean; turnedOff: boolean };
export type Joined = { accountId: string; memberId: string };

/** What a test or a screen needs around the port. A live test builds the same one on the local database. */
export interface InboxWorld {
  /** An account that has not joined. */
  addAccount(accountId?: string): Promise<string>;
  /** Joins an account, a new one unless it is given. After `close` it joins again under a new member id. */
  join(person?: { accountId?: string; handle?: string; displayName?: string; audience?: Audience }): Promise<Joined>;
  /** What People and Safety know about this person. */
  set(accountId: string, change: Partial<Standing>): Promise<void>;
  setAudience(person: Joined, audience: Audience): Promise<void>;
  close(accountId: string): Promise<void>;
  /** `asked`: the follow waits for the yes of somebody with a page for followers. */
  follow(from: Joined, to: Joined, yes?: boolean | "asked"): Promise<void>;
  block(by: Joined, of: Joined, yes?: boolean): Promise<void>;
  mute(by: Joined, of: Joined, yes?: boolean): Promise<void>;
  /** A wine page with one vintage. */
  addWine(wine?: Partial<Pick<NamedWine, "producer" | "name" | "vintage" | "style">>): Promise<{ wineId: string; editionId: string }>;
  addPhoto(accountId: string): Promise<string>;
  /** The photo is gone from Media, as when a moderator removes it. */
  removePhoto(mediaId: string): Promise<void>;
  /** A club that this person runs, with its room. Answers its id. */
  startClub(organiser: Joined, name?: string): Promise<string>;
  enterClub(clubId: string, person: Joined): Promise<void>;
  /** `others`: an organiser put this person out. */
  leaveClub(clubId: string, person: Joined, by?: "self" | "others"): Promise<void>;
  closeClub(clubId: string): Promise<void>;
  /** A producer's page that nobody runs. Answers its id. */
  addPage(name?: string): Promise<string>;
  /** The first one on a team is its manager, whatever `role` says. */
  joinTeam(pageId: string, person: Joined, role?: ProducerRole): Promise<void>;
  /** When the last manager leaves, the team ends. */
  leaveTeam(pageId: string, person: Joined): Promise<void>;
  /** A moderator finds that the claim of the page's newest team was false: it ends, and what it wrote goes with it. */
  takePage(pageId: string): Promise<void>;
  /** `can_see` says no to this message, wine page, club, producer's page or thing a notice is about, or yes again: as when a moderator hides it. */
  hide(id: string, yes?: boolean): Promise<void>;
  /** Makes something that everybody can see, for a notice to be about. Null while this world has no table for it. */
  addThing(kind: ItemKind): Promise<string | null>;
  /** The switch of a kind, `message` unless another is named. */
  switchOn(on: boolean, kind?: "message" | "producer_page"): Promise<void>;
  /** Time passes. The database world moves back the times it stored. */
  later(hours: number): Promise<void>;
  /** `open_chat`. Fails with INBOX_NOT_FOUND when either profile is closed. */
  openChat(from: Joined, to: Joined): Promise<string>;
  notify(notice: { to: Joined; by?: Joined; kind: NoticeKind; about?: string; opens?: string }): Promise<void>;
  forgetNotice(notice: { to: Joined; by?: Joined; kind: NoticeKind; about?: string }): Promise<void>;
  /** The port for one signed-in account. Null has no session. */
  reader(accountId: string | null): InboxPort;
}
