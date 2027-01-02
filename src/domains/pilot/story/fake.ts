import type { Audience, Person } from "@/domains/pilot/people/port";
import { canSee } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  inStory, isNewEntry, joinWatches, NEW_COUNT_MAX, startOf, STORY_PAGE, storyOrder, storyQuerySchema, storyRequestSchema, WATCHES_MAX,
  type StoryAnswer, type StoryEntry, type StoryPort, type StoryQuery, type StoryRead, type StoryRefusalCode, type StoryResult, type StorySource,
  type StoryView, type Watch, type WatchMarks,
} from "./port";

/**
 * The story port in memory, for screens and tests. It is not a permission boundary and keeps nothing.
 * Accounts stand in for actors. The other lanes' tables are stood in by `people`, `items`, `follows`, `blocks` and `mutes`, which a
 * test or a demo fills in directly; what a person does through the port goes through `as(accountId)`.
 */
export type FakePerson = {
  accountId: string; memberId: string; handle: string; displayName: string; ageConfirmed: boolean; withdrawn: boolean; closed: boolean; disabled: boolean;
};
type FakeWine = { wineId: string; name: string; producer: string; hidden: boolean };
type Named = StoryEntry["vintages"][number];
type Vintage = Named["vintage"];
type Lean<T> = T extends unknown ? Omit<T, "id" | "date" | "arrivedAt" | "isNew" | "vintages" | "own" | "source" | "cut"> : never;
export type FakeItem = {
  id: string; date: string | null;
  /** `at` is when the item named this wine. Null for a wine of a blind tasting that isn't revealed. */
  wines: { wineId: string; editionId: string | null; at: string | null }[];
  /** What the entry shows. A text is given whole. */
  shows: Lean<StoryEntry>;
  /** The member id of the person who wrote it. Null for what no one person owns. */
  writer: string | null;
  /** Of a page's post: whether the writer is still on the team that wrote it. */
  onTeam: boolean;
  /** The name it stands under. Null: the writer's own. */
  source: Exclude<StorySource, Person> | null;
  /**
   * The only people its page or its club lets in, by member id, whatever the audience says. Null when it leaves that to the audience.
   * A post of a producer's page that a moderator hid: the team that runs it now, without who is suspended. A lesson of that page, and what a team
   * wrote that lost the page over a false claim: nobody. A tasting that isn't open to everyone: whoever `canSeeEvent` of Clubs lets in, which can be somebody who is invited.
   */
  letsIn: string[] | null;
  audience: Audience; hidden: boolean;
  /** Also a review that a merge set aside, and a tasting that was cancelled. */
  deleted: boolean;
};

class Refused extends Error {
  constructor(readonly code: StoryRefusalCode) { super(code); }
}
const refuse = (code: StoryRefusalCode): never => { throw new Refused(code); };
async function answer<T>(work: () => T): Promise<StoryAnswer<T>> {
  try {
    // A copy, so that nothing a caller does to an answer changes what is held here.
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

const pair = (from: string, to: string) => `${from} ${to}`;
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;
const earliest = (times: string[]) => times.reduce((one, other) => (one < other ? one : other));
const latest = (times: string[]) => times.reduce((one, other) => (one > other ? one : other));

/** From old to new, then `non_vintage`: a letter comes after every digit. */
const byVintage = (one: Named, other: Named) => (`${one.vintage} ${one.editionId}` < `${other.vintage} ${other.editionId}` ? -1 : 1);

const CURSOR = /^(\S*) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z) ([a-z_]+) ([0-9a-f-]{36})$/;
const cursorOf = ({ date, arrivedAt, kind, id }: StoryEntry) => `${date ?? ""} ${arrivedAt} ${kind} ${id}`;
function placeOf(cursor: string) {
  const [, date, arrivedAt, kind, id] = CURSOR.exec(cursor) ?? refuse("STORY_REQUEST_INVALID");
  return { date: date || null, arrivedAt, kind: kind as StoryEntry["kind"], id };
}

export class FakeStory {
  /** One row per profile. A person who closes one and joins again has two, with one account. */
  readonly people: FakePerson[] = [];
  readonly items: FakeItem[] = [];
  /** Key: follower, then followed, both member ids. Accepted ones only. */
  readonly follows = new Set<string>();
  /** Key: the account that blocks or mutes, then the other account. */
  readonly blocks = new Set<string>();
  readonly mutes = new Set<string>();
  private readonly wines = new Map<string, FakeWine>();
  private readonly editions = new Map<string, { wineId: string; vintage: Vintage }>();
  /** A page or a vintage that was merged, and what it became. */
  private readonly merged = new Map<string, string>();
  /** Key: account, then the page that stands. */
  private readonly watches = new Map<string, WatchMarks>();
  private readonly answers = new Map<string, { command: string; result: StoryResult }>();
  private last = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  /**
   * What one signed-in person can do and read; null is a visitor who has passed the age screen. An account that has not
   * joined gets PEOPLE_NOT_JOINED here: for a story the route then asks as for a visitor.
   */
  as(accountId: string | null): StoryPort {
    return {
      run: (request) => answer(() => this.run(accountId, request)),
      read: <Q extends StoryQuery>(query: Q) => answer(() => this.read(accountId, query) as StoryRead<Q["view"]>),
    };
  }

  /** The time now, later than any it gave before. */
  stamp(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }

  join(person: Pick<FakePerson, "accountId" | "memberId" | "handle" | "displayName"> & Partial<FakePerson>): FakePerson {
    const whole = { ageConfirmed: true, withdrawn: false, closed: false, disabled: false, ...person };
    this.people.push(whole);
    return whole;
  }

  /** Closes the open profile, which deletes its watches and every follow on either side. */
  close(accountId: string): void {
    const person = this.reader(accountId);
    person.closed = true;
    for (const [key] of this.watchesOf(accountId)) this.watches.delete(key);
    for (const key of [...this.follows]) if (key.split(" ").includes(person.memberId)) this.follows.delete(key);
  }

  addWine(wineId: string, producer: string, name: string, vintages: Record<string, Vintage> = {}): FakeWine {
    const wine = { wineId, producer, name, hidden: false };
    this.wines.set(wineId, wine);
    for (const [editionId, vintage] of Object.entries(vintages)) this.editions.set(editionId, { wineId, vintage });
    return wine;
  }

  put(item: Pick<FakeItem, "id" | "date" | "wines" | "shows"> & Partial<FakeItem>): FakeItem {
    const whole = { writer: null, onTeam: true, source: null, letsIn: null, audience: "everyone" as const, hidden: false, deleted: false, ...item };
    this.items.push(whole);
    return whole;
  }

  /** Makes one page, or one vintage, part of another. The database moves nothing: it joins two watches on each read. */
  merge(from: string, into: string): void {
    this.merged.set(from, into);
    for (const [key, marks] of [...this.watches]) {
      const [accountId, wineId] = key.split(" ");
      if (wineId !== from) continue;
      const kept = pair(accountId, this.standing(into));
      const other = this.watches.get(kept);
      this.watches.delete(key);
      this.watches.set(kept, other ? joinWatches(marks, other) : marks);
    }
  }

  private standing(id: string): string {
    const into = this.merged.get(id);
    return into === undefined ? id : this.standing(into);
  }

  private watchesOf(accountId: string): [string, WatchMarks][] {
    return [...this.watches].filter(([key]) => key.startsWith(pair(accountId, "")));
  }

  /** The signed-in person's open profile. */
  private reader(accountId: string): FakePerson {
    const own = this.people.filter((person) => person.accountId === accountId);
    if (own.some((person) => person.disabled)) return refuse("SETUP_ACTOR_DISABLED");
    return own.find((person) => !person.closed) ?? refuse("PEOPLE_NOT_JOINED");
  }

  /** The page that stands, if anyone may open it. */
  private openWine(asked: string): FakeWine {
    const wine = this.wines.get(this.standing(asked));
    return wine && !wine.hidden ? wine : refuse("STORY_NOT_FOUND");
  }

  /** Every entry of a standing page that this reader may see, in order. Nothing about the others leaves this function. */
  private entries(viewer: string | null, wineId: string, seenUntil: string | null): StoryEntry[] {
    const me = viewer === null ? null : this.reader(viewer);
    return this.items.flatMap((item) => {
      if (item.letsIn !== null && (me === null || !item.letsIn.includes(me.memberId))) return [];
      const writer = this.people.find((person) => person.memberId === item.writer) ?? null;
      const isOwn = writer !== null && writer === me && (item.source === null || item.onTeam);
      // Under a page's name nothing about the writer counts, or the difference would tell who it is.
      const author = item.source === null ? writer : null;
      const sees = canSee({
        viewer: me === null ? "signed_out" : "member", own: isOwn, audience: item.audience, hidden: item.hidden, deleted: item.deleted || author?.closed === true || author?.disabled === true,
        blocked: me !== null && author !== null && (this.blocks.has(pair(me.accountId, author.accountId)) || this.blocks.has(pair(author.accountId, me.accountId))),
        withdrawn: author?.withdrawn === true,
        follows: me !== null && author !== null && this.follows.has(pair(me.memberId, author.memberId)),
      });
      const muted = me !== null && author !== null && this.mutes.has(pair(me.accountId, author.accountId));
      const naming = item.wines.filter((wine): wine is typeof wine & { at: string } => wine.at !== null && this.standing(wine.wineId) === wineId);
      if (!inStory({ sees, muted, namesWine: naming.length > 0 })) return [];
      const editionIds = new Set(naming.flatMap(({ editionId }) => (editionId === null ? [] : [this.standing(editionId)])));
      const placed = {
        id: item.id, date: item.date, arrivedAt: earliest(naming.map(({ at }) => at)), own: isOwn ? item.audience : null,
        vintages: [...editionIds].map((editionId) => ({ editionId, vintage: this.editions.get(editionId)!.vintage })).sort(byVintage),
      };
      const text = "text" in item.shows ? (item.shows.text === null ? { cut: false } : startOf(item.shows.text)) : {};
      // A photo goes by the account of who uploaded it, also under a page's name: their own newest yes or no, under any profile, and never to hide it from them.
      const latestProfile = this.people.filter(({ accountId }) => accountId === writer?.accountId).at(-1);
      const photo = "photo" in item.shows && latestProfile?.withdrawn && latestProfile.accountId !== viewer ? { photo: null } : {};
      return [{ ...item.shows, ...text, ...photo, ...placed, source: item.source ?? nameOf(writer), isNew: isNewEntry(placed, seenUntil) } as StoryEntry];
    }).sort(storyOrder);
  }

  private watch(marks: WatchMarks, entries: StoryEntry[]): Watch {
    const newCount = Math.min(entries.filter((entry) => entry.isNew).length, NEW_COUNT_MAX);
    return { ...marks, readTo: latest([marks.seenUntil, ...entries.map((entry) => entry.arrivedAt)]), newCount };
  }

  private read(accountId: string | null, input: unknown): StoryRead<StoryView> {
    const parsed = storyQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("STORY_REQUEST_INVALID");
    const query = parsed.data;
    if (accountId !== null && !this.reader(accountId).ageConfirmed) return refuse("PEOPLE_AGE_NEEDED");
    if (query.view === "watched") {
      const rows = this.watchesOf(accountId ?? refuse("SETUP_AUTH_REQUIRED")).map(([key, marks]) => {
        const { wineId, producer, name, hidden } = this.wines.get(key.split(" ")[1])!;
        return { wineId, wine: hidden ? null : { producer, name }, watch: this.watch(marks, hidden ? [] : this.entries(accountId, wineId, marks.seenUntil)) };
      });
      return { rows: rows.sort((one, other) => (one.watch.since < other.watch.since ? 1 : -1)) };
    }
    const { wineId } = this.openWine(query.wineId);
    const editionId = query.editionId === undefined ? null : this.standing(query.editionId);
    if (editionId !== null && this.standing(this.editions.get(editionId)?.wineId ?? "") !== wineId) return refuse("STORY_NOT_FOUND");
    const after = query.after === undefined ? null : placeOf(query.after);
    const marks = accountId === null ? undefined : this.watches.get(pair(accountId, wineId));
    const all = this.entries(accountId, wineId, marks?.seenUntil ?? null);
    const rest = all.filter((entry) => (editionId === null || entry.vintages.some((vintage) => vintage.editionId === editionId))
      && (query.only === undefined || entry.isNew) && (after === null || storyOrder(after, entry) < 0));
    const rows = rest.slice(0, STORY_PAGE);
    return { wineId, editionId, watch: marks ? this.watch(marks, all) : null, rows, next: rest.length > STORY_PAGE ? cursorOf(rows[STORY_PAGE - 1]) : null };
  }

  private run(accountId: string | null, input: unknown): StoryResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = storyRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("STORY_REQUEST_INVALID");
    const { command, operationKey } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const { ageConfirmed } = this.reader(accountId);
    const key = pair(accountId, this.standing(command.wineId));
    const result = (changed: boolean): StoryResult =>
      ({ version: 1, operationKey, replayed: false, kind: command.kind, wineId: command.wineId, outcome: changed ? "done" : "unchanged" });
    if (command.kind === "mark_read") {
      const held = this.watches.get(key);
      const until = earliest([command.readTo, moment(Math.max(this.clock() * 1000, this.last))]);
      if (held === undefined || until <= held.seenUntil) return result(false);
      held.seenUntil = until;
      return result(true);
    }
    const first = this.answers.get(pair(accountId, operationKey));
    if (first) return first.command === JSON.stringify(command) ? { ...first.result, replayed: true } : refuse("STORY_KEY_CONFLICT");
    const done = result(command.kind === "watch" ? this.startWatch(accountId, key, command.wineId, ageConfirmed) : this.watches.delete(key));
    this.answers.set(pair(accountId, operationKey), { command: JSON.stringify(command), result: done });
    return done;
  }

  private startWatch(accountId: string, key: string, wineId: string, ageConfirmed: boolean): boolean {
    if (!ageConfirmed) return refuse("PEOPLE_AGE_NEEDED");
    this.openWine(wineId);
    if (this.watches.has(key)) return false;
    if (this.watchesOf(accountId).length >= WATCHES_MAX) return refuse("STORY_WATCHES_FULL");
    const since = this.stamp();
    this.watches.set(key, { since, seenUntil: since });
    return true;
  }
}

/** How an answer names the person who wrote something. */
function nameOf(writer: FakePerson | null): Person {
  if (writer === null) return { state: "former" };
  const { memberId, handle, displayName } = writer;
  return writer.withdrawn ? { state: "hidden", memberId } : { state: "member", memberId, handle, displayName };
}
