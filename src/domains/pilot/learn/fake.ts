import { actRefusal } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  isLearnRefusal, learnQuerySchema, learnRequestSchema, LESSON_HOURLY_ALLOWANCE, LESSON_LIMITS,
  type LearnAnswer, type LearnCommand, type LearnPort, type LearnQuery, type LearnRead, type LearnRefusalCode, type LearnResult, type LearnView,
  type LessonAuthor, type LessonContent, type LessonWine, type NamedWine, type WriteAs,
} from "./port";

/**
 * The Learn port in memory, for tests and local screens until the `lessons` migration is connected. It is not a permission
 * boundary and keeps nothing. What other lanes know stands in the public fields, which a test or a demo
 * fills in directly. What a person does goes through `as(accountId)`.
 */
export type FakeReader = {
  accountId: string; memberId: string; handle: string; displayName: string;
  ageConfirmed: boolean; consented: boolean; suspended: boolean; moderator: boolean; turnedOff: boolean;
};
/** `accepted`: a moderator accepted this team's claim. `team`: the accounts on it now, with their role. */
export type FakeProducer = { name: string; accepted: boolean; hidden: boolean; teamId: string; team: Record<string, "manager" | "writer"> };
/** `editions`: the vintages by edition id. `mergedInto`: the page that this one went into, where the same vintage takes its place. */
export type FakeWine = Pick<NamedWine, "producer" | "name" | "style"> & { editions: Record<string, NonNullable<NamedWine["vintage"]>>; hidden: boolean; mergedInto: string | null };

type VersionAt = { version: number; at: string };
type Version = { content: LessonContent; note: string | null; at: string };
/** `teamId`: the page's team that published it, null for Terroir. `writer`: the member id that published version 1. */
type Lesson = { lessonId: string; author: WriteAs; teamId: string | null; writer: string; versions: Version[]; removed: boolean };
type Command<K extends LearnCommand["kind"]> = Extract<LearnCommand, { kind: K }>;
type Query<V extends LearnView> = Extract<LearnQuery, { view: V }>;

class Refused extends Error {
  constructor(readonly code: LearnRefusalCode) { super(code); }
}
const refuse = (code: LearnRefusalCode): never => { throw new Refused(code); };
async function answer<T>(work: () => T): Promise<LearnAnswer<T>> {
  try {
    // A copy, so that nothing a caller does to an answer changes what is held here.
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

const PAGE = 50;
const HOUR = 3_600_000_000;
const MARK = /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z_[0-9a-f-]{36}$/;
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);
const newest = ({ versions }: Lesson) => versions[versions.length - 1];
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;

/** Newest first, then by id. `after` is the mark of the last row the caller has seen, so a row that came or went moves no other. */
function pageOf<T>(rows: { at: string; id: string; row: T }[], after: string | undefined): { rows: T[]; next: string | null } {
  if (after !== undefined && !MARK.test(after)) return refuse("LEARN_REQUEST_INVALID");
  const [at, id] = after?.split("_") ?? ["~", ""];
  const rest = rows.filter((one) => one.at < at || (one.at === at && one.id > id))
    .sort((one, other) => (one.at === other.at ? (one.id < other.id ? -1 : 1) : one.at < other.at ? 1 : -1));
  return { rows: rest.slice(0, PAGE).map(({ row }) => row), next: rest.length > PAGE ? `${rest[PAGE - 1].at}_${rest[PAGE - 1].id}` : null };
}

export class FakeLearn {
  /** By account. An account that is not here has not joined. */
  readonly members = new Map<string, FakeReader>();
  readonly producers = new Map<string, FakeProducer>();
  readonly wines = new Map<string, FakeWine>();
  /** The lessons that a moderator hid. */
  readonly hidden = new Set<string>();
  /** The teams whose claim was false. */
  readonly falseTeams = new Set<string>();
  readonly switches = { lesson: true, producer_page: true };
  private readonly lessons = new Map<string, Lesson>();
  /** By member id, then by lesson id. */
  private readonly progress = new Map<string, Map<string, VersionAt>>();
  /** By account, then by operation key. */
  private readonly answers = new Map<string, Map<string, { command: string; result: LearnResult }>>();
  private uses: { by: string; micros: number }[] = [];
  private last = 0;

  constructor(private readonly clock: () => number = Date.now, private readonly newId: () => string = () => crypto.randomUUID()) {}

  /** What one person can do and read. Null is a visitor who has passed the age check. */
  as(accountId: string | null): LearnPort {
    return {
      run: (request) => answer(() => this.run(accountId, request)),
      read: <Q extends LearnQuery>(query: Q) => answer(() => this.read(accountId, query) as LearnRead<Q["view"]>),
    };
  }

  join(person: Pick<FakeReader, "accountId" | "memberId" | "handle" | "displayName"> & Partial<FakeReader>): FakeReader {
    const member = { ageConfirmed: true, consented: true, suspended: false, moderator: false, turnedOff: false, ...person };
    this.members.set(member.accountId, member);
    return member;
  }

  /** The person closes their profile. Their progress goes with it, and so do their stored answers. */
  leave(accountId: string): void {
    this.progress.delete(this.members.get(accountId)?.memberId ?? "");
    this.answers.delete(accountId);
    this.members.delete(accountId);
  }

  private now(): number {
    return Math.max(this.clock() * 1000, this.last);
  }

  private stamp(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }

  private joined(accountId: string | null): FakeReader {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const member = this.members.get(accountId) ?? refuse("PEOPLE_NOT_JOINED");
    return member.turnedOff ? refuse("SETUP_ACTOR_DISABLED") : member;
  }

  /* ---------------------------------------------------------------- What other lanes' helpers answer */

  /** The team that runs the page now. */
  private teamOf(author: WriteAs): string | null {
    return author.kind === "producer" ? this.producers.get(author.pageId)!.teamId : null;
  }

  /** `can_see` for a lesson: the same for everyone. */
  private isOpen({ lessonId, author, teamId, removed }: Lesson): boolean {
    return !removed && !this.hidden.has(lessonId) && (author.kind === "terroir" || (this.producers.get(author.pageId)?.hidden === false && !this.falseTeams.has(teamId!)));
  }

  /** `page_role`, and for Terroir whether this person moderates. */
  private roleFor({ accountId, moderator }: FakeReader, author: WriteAs): "moderator" | "manager" | "writer" | null {
    if (author.kind === "terroir") return moderator ? "moderator" : null;
    const page = this.producers.get(author.pageId);
    return page?.accepted ? page.team[accountId] ?? null : null;
  }

  /** What `assert_page_act` says about a hidden page. Terroir is never hidden. */
  private canWriteFor(me: FakeReader, author: WriteAs): boolean {
    return this.roleFor(me, author) !== null && (author.kind === "terroir" || !this.producers.get(author.pageId)!.hidden);
  }

  private mayChange(me: FakeReader, lesson: Lesson): boolean {
    const role = this.roleFor(me, lesson.author);
    return role !== null && (role !== "writer" || lesson.writer === me.memberId) && this.teamOf(lesson.author) === lesson.teamId;
  }

  /** `wine_now`: the page and the vintage that stand for this one now, or null. */
  private wineNow({ wineId, editionId }: LessonWine): LessonWine | null {
    const page = this.wines.get(wineId);
    if (!page || (editionId !== null && !Object.hasOwn(page.editions, editionId))) return null;
    if (page.mergedInto === null) return page.hidden ? null : { wineId, editionId };
    const vintages = Object.entries(this.wines.get(page.mergedInto)?.editions ?? {});
    const kept = editionId === null ? null : vintages.find(([, vintage]) => vintage === page.editions[editionId])?.[0];
    return kept === undefined ? null : this.wineNow({ wineId: page.mergedInto, editionId: kept });
  }

  /** The wines as they stand now, without doubles. `lost` answers for each one that is hidden or not there. */
  private winesNow(wines: LessonWine[], lost: () => LessonWine[]): LessonWine[] {
    const now = wines.flatMap((wine) => this.wineNow(wine) ?? lost());
    return now.filter((wine, index) => now.findIndex((other) => same(other, wine)) === index);
  }

  private authorOf(author: WriteAs): LessonAuthor {
    return author.kind === "terroir" ? author : { ...author, name: this.producers.get(author.pageId)!.name };
  }

  /* ---------------------------------------------------------------- Commands */

  private run(accountId: string | null, input: unknown): LearnResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = learnRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("LEARN_REQUEST_INVALID");
    const { operationKey, command } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const me = this.joined(accountId);
    const mine = this.answers.get(accountId) ?? new Map<string, { command: string; result: LearnResult }>();
    const first = mine.get(operationKey);
    if (first) return first.command === JSON.stringify(command) ? { ...first.result, replayed: true } : refuse("LEARN_KEY_CONFLICT");
    const answered = { version: 1 as const, operationKey, replayed: false };
    const result: LearnResult = command.kind === "finish" ? { ...answered, kind: "finish", ...this.finish(me, command) }
      : command.kind === "unfinish" ? { ...answered, kind: "unfinish", ...this.unfinish(me, command) }
        : command.kind === "publish" ? { ...answered, kind: "publish", ...this.publish(me, command) }
          : command.kind === "revise" ? { ...answered, kind: "revise", ...this.revise(me, command) }
            : { ...answered, kind: "remove", ...this.remove(me, command) };
    this.answers.set(accountId, mine.set(operationKey, { command: JSON.stringify(command), result }));
    return result;
  }

  private finish(me: FakeReader, { lessonId, version }: Command<"finish">) {
    if (!me.ageConfirmed) return refuse("PEOPLE_AGE_NEEDED");
    const lesson = this.lessons.get(lessonId);
    if (!lesson || !this.isOpen(lesson)) return refuse("LEARN_NOT_FOUND");
    if (version > lesson.versions.length) return refuse("LEARN_REQUEST_INVALID");
    const before = this.finishedBy(me, lessonId);
    if (before && before.version >= version) return { lessonId, outcome: "unchanged" as const, finished: before };
    const finished = { version, at: this.stamp() };
    this.progress.set(me.memberId, (this.progress.get(me.memberId) ?? new Map<string, VersionAt>()).set(lessonId, finished));
    return { lessonId, outcome: "done" as const, finished };
  }

  private unfinish(me: FakeReader, { lessonId }: Command<"unfinish">) {
    return { lessonId, outcome: this.progress.get(me.memberId)?.delete(lessonId) ? "done" as const : "unchanged" as const };
  }

  /** `assert_can_act`. The use is recorded by the command itself, once nothing refuses it. */
  private assertCanAct(me: FakeReader): void {
    const recent = this.uses.filter(({ by, micros }) => by === me.accountId && micros > this.now() - HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: true, ageConfirmed: me.ageConfirmed, consented: me.consented, suspended: me.suspended,
      switchedOn: this.switches.lesson, underAllowance: recent.length < LESSON_HOURLY_ALLOWANCE.write_lesson,
    });
    if (refusal !== null && isLearnRefusal(refusal)) refuse(refusal);
  }

  private assertPageOpen(author: WriteAs): void {
    if (author.kind === "producer" && !this.switches.producer_page) refuse("SAFETY_NOT_OPEN");
  }

  private checked(content: LessonContent): LessonContent {
    if (content.sources.length === 0) refuse("LEARN_SOURCE_NEEDED");
    return { ...content, wines: this.winesNow(content.wines, () => refuse("LEARN_WINE_NOT_FOUND")) };
  }

  private publish(me: FakeReader, { author, content }: Command<"publish">) {
    if (!this.canWriteFor(me, author)) return refuse("LEARN_NOT_AUTHOR");
    this.assertPageOpen(author);
    this.assertCanAct(me);
    const first: Version = { content: this.checked(content), note: null, at: this.stamp() };
    const lessonId = this.newId();
    this.lessons.set(lessonId, { lessonId, author, teamId: this.teamOf(author), writer: me.memberId, versions: [first], removed: false });
    this.uses.push({ by: me.accountId, micros: this.now() });
    return { lessonId, outcome: "done" as const, published: { version: 1, at: first.at } };
  }

  private revise(me: FakeReader, { lessonId, expectedVersion, note, content }: Command<"revise">) {
    const lesson = this.lessons.get(lessonId);
    if (!lesson || !this.mayChange(me, lesson) || !this.canWriteFor(me, lesson.author)) return refuse("LEARN_NOT_AUTHOR");
    this.assertPageOpen(lesson.author);
    this.assertCanAct(me);
    if (!this.isOpen(lesson)) return refuse("LEARN_NOT_FOUND");
    if (lesson.versions.length !== expectedVersion) return refuse("LEARN_LESSON_CHANGED");
    const next = this.checked(content), before = newest(lesson).content;
    // The author was never shown a wine that is hidden now, so it stays. Last on both sides, or its place alone would be a change.
    const unseen = before.wines.filter((wine) => this.wineNow(wine) === null);
    next.wines = [...next.wines, ...unseen].slice(0, LESSON_LIMITS.wines);
    const changed = !same(next, { ...before, wines: [...this.winesNow(before.wines, () => []), ...unseen] });
    if (changed) lesson.versions.push({ content: next, note, at: this.stamp() });
    this.uses.push({ by: me.accountId, micros: this.now() });
    return { lessonId, outcome: changed ? "done" as const : "unchanged" as const, published: { version: lesson.versions.length, at: newest(lesson).at } };
  }

  private remove(me: FakeReader, { lessonId }: Command<"remove">) {
    const lesson = this.lessons.get(lessonId);
    if (!lesson || !this.mayChange(me, lesson)) return refuse("LEARN_NOT_AUTHOR");
    if (me.suspended && (lesson.author.kind === "terroir" || lesson.writer !== me.memberId)) return refuse("SAFETY_SUSPENDED");
    if (lesson.removed) return { lessonId, outcome: "unchanged" as const };
    lesson.removed = true;
    for (const version of lesson.versions) Object.assign(version, { note: null, content: { title: "", summary: "", sections: [], sources: [], wines: [] } });
    return { lessonId, outcome: "done" as const };
  }

  /* ---------------------------------------------------------------- Reads */

  private read(accountId: string | null, input: LearnQuery): LearnRead<LearnView> {
    const parsed = learnQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("LEARN_REQUEST_INVALID");
    const query = parsed.data;
    if (query.view === "finished") return this.finished(this.joined(accountId), query);
    if (query.view === "authoring") return this.authoring(this.joined(accountId), query);
    // The server asks as a visitor for an account that has not joined or is turned off.
    const member = accountId === null ? undefined : this.members.get(accountId);
    const me = member && !member.turnedOff ? member : null;
    if (me?.ageConfirmed === false) return refuse("PEOPLE_AGE_NEEDED");
    return query.view === "lesson" ? this.lesson(me, query) : this.list(me, query);
  }

  private head({ lessonId, author, versions }: Lesson) {
    return { lessonId, author: this.authorOf(author), version: versions.length, publishedAt: versions[0].at, changedAt: versions[versions.length - 1].at };
  }

  private finishedBy(me: FakeReader | null, lessonId: string): VersionAt | null {
    return (me && this.progress.get(me.memberId)?.get(lessonId)) ?? null;
  }

  private list(me: FakeReader | null, { wineId, editionId, after }: Query<"lessons">): LearnRead<"lessons"> {
    const asked = wineId === undefined ? null : this.wineNow({ wineId, editionId: editionId ?? null });
    const names = (lesson: Lesson) => this.winesNow(newest(lesson).content.wines, () => [])
      .some((wine) => wine.wineId === asked?.wineId && (asked.editionId === null || wine.editionId === null || wine.editionId === asked.editionId));
    const open = [...this.lessons.values()].filter((lesson) => this.isOpen(lesson) && (wineId === undefined || names(lesson)));
    return pageOf(open.map((lesson) => {
      const { title, summary } = newest(lesson).content;
      return { at: lesson.versions[0].at, id: lesson.lessonId, row: { ...this.head(lesson), title, summary, finished: this.finishedBy(me, lesson.lessonId) } };
    }), after);
  }

  private lesson(me: FakeReader | null, { id }: Query<"lesson">): LearnRead<"lesson"> {
    const lesson = this.lessons.get(id);
    if (!lesson || !this.isOpen(lesson)) return refuse("LEARN_NOT_FOUND");
    const { content } = newest(lesson);
    const wines = this.winesNow(content.wines, () => []).map((wine) => {
      const { producer, name, style, editions } = this.wines.get(wine.wineId)!;
      return { ...wine, producer, name, vintage: wine.editionId === null ? null : editions[wine.editionId], style };
    });
    const changes = lesson.versions.flatMap(({ note, at }, index) => (note === null ? [] : [{ version: index + 1, at, note }])).slice(-20).reverse();
    return { ...this.head(lesson), ...content, wines, changes, mine: me && { finished: this.finishedBy(me, id), canChange: this.mayChange(me, lesson) } };
  }

  private finished(me: FakeReader, { after }: Query<"finished">): LearnRead<"finished"> {
    return pageOf([...this.progress.get(me.memberId) ?? []].map(([lessonId, finished]) => {
      const lesson = this.lessons.get(lessonId);
      const shown = lesson && this.isOpen(lesson) ? { author: this.authorOf(lesson.author), title: newest(lesson).content.title, version: lesson.versions.length } : null;
      return { at: finished.at, id: lessonId, row: { lessonId, finished, lesson: shown } };
    }), after);
  }

  private authoring(me: FakeReader, { after }: Query<"authoring">): LearnRead<"authoring"> {
    const all: WriteAs[] = [{ kind: "terroir" }, ...[...this.producers.keys()].map((pageId) => ({ kind: "producer" as const, pageId }))];
    const theirs = [...this.lessons.values()].filter((lesson) => !lesson.removed && this.mayChange(me, lesson));
    return {
      authors: all.filter((author) => this.canWriteFor(me, author)).map((author) => this.authorOf(author)),
      ...pageOf(theirs.map((lesson) => {
        const title = this.hidden.has(lesson.lessonId) ? null : newest(lesson).content.title;
        return { at: lesson.versions[0].at, id: lesson.lessonId, row: { ...this.head(lesson), title } };
      }), after),
    };
  }
}
