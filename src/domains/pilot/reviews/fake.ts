import type { Audience, Person } from "@/domains/pilot/people/port";
import { actRefusal, canSee } from "@/domains/pilot/safety/port";
import type { NamedWine } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  averageOf, countsInRating, isReviewsRefusal, PRICE_YEARS, rangesOf, REVIEWS_HOURLY_ALLOWANCES, REVIEWS_PAGE, reviewsQuerySchema, reviewsRequestSchema,
  type OwnReview, type PriceRow, type Rating, type ReviewRow, type ReviewsAnswer, type ReviewsCommand, type ReviewsPort, type ReviewsQuery, type ReviewsRead,
  type ReviewsRecord, type ReviewsRefusalCode, type ReviewsResult, type ReviewsView,
} from "./port";

/**
 * The reviews port in memory, for screens and tests. It is not a permission boundary and keeps nothing. Accounts stand in for actors.
 * The other lanes' tables are stood in by `people`, `follows`, `blocks`, `mutes`, `hidden` and `staff`, which a test or a demo fills in.
 */
export type FakePerson = {
  accountId: string; memberId: string; handle: string; displayName: string; /** Who may open the profile. */ audience: Audience;
  ageConfirmed: boolean; consent: "given" | "none" | "withdrawn"; suspended: boolean; closed: boolean; disabled: boolean;
};
type Vintage = NamedWine["vintage"];
type FakeWine = { wineId: string; producer: string; name: string; hidden: boolean };
type Version = OwnReview["earlier"][number];
type Review = {
  reviewId: string; memberId: string; wineId: string; editionId: string | null; audience: Audience; halfStars: number; text: string | null;
  writtenAt: string; changedAt: string | null; earlier: Version[]; deleted: boolean;
};
type Price = Pick<PriceRow, "priceId" | "price" | "shop" | "seenOn"> & { memberId: string; wineId: string; editionId: string | null; addedAt: string; deleted: boolean };

class Refused extends Error {
  constructor(readonly code: ReviewsRefusalCode) { super(code); }
}
const refuse = (code: ReviewsRefusalCode): never => { throw new Refused(code); };
async function answer<T>(work: () => T): Promise<ReviewsAnswer<T>> {
  try {
    // A copy, so that nothing a caller does to an answer changes what is held here.
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

const HOUR = 3_600_000;
const pair = (from: string, to: string) => `${from} ${to}`;
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;
const dayOf = (millis: number) => new Date(millis).toISOString().slice(0, 10);
const CURSOR = /^[0-9TZ:.-]+ [0-9a-f-]{36}$/, RECORDS_CURSOR = /^[0-9-]{10}T[0-9:.]+Z [0-9a-f-]{36} \d{9}$/;
const newestFirst = (one: string, other: string) => (one < other ? 1 : one > other ? -1 : 0);
const changed = (one: Review) => `${one.changedAt ?? one.writtenAt} ${one.reviewId}`;

/** One page of rows in the order of their marks, newest first. */
function pageOf<T>(rows: readonly T[], markOf: (row: T) => string, after: string | undefined, cursor = CURSOR): { rows: T[]; next: string | null } {
  if (after !== undefined && !cursor.test(after)) return refuse("REVIEWS_REQUEST_INVALID");
  const rest = [...rows].sort((one, other) => newestFirst(markOf(one), markOf(other))).filter((row) => after === undefined || markOf(row) < after);
  return { rows: rest.slice(0, REVIEWS_PAGE), next: rest.length > REVIEWS_PAGE ? markOf(rest[REVIEWS_PAGE - 1]) : null };
}

export class FakeReviews {
  /** One row per profile. A person who closes one and joins again has two, with one account. */
  readonly people: FakePerson[] = [];
  /** Key: follower, then followed, both member ids. Accepted ones only. */
  readonly follows = new Set<string>();
  /** Key: the account that blocks or mutes, then the other account. */
  readonly blocks = new Set<string>();
  readonly mutes = new Set<string>();
  /** Reviews and prices that a moderator hid, by id. */
  readonly hidden = new Set<string>();
  /** Key: a member id, then the producer's name. Whoever works or worked there. */
  readonly staff = new Set<string>();
  readonly switches = { review: true, price: true };
  private readonly wines = new Map<string, FakeWine>();
  private readonly editions = new Map<string, { wineId: string; vintage: Vintage }>();
  /** A page or a vintage that was merged, and what it became. */
  private readonly merged = new Map<string, string>();
  private readonly reviews: Review[] = [];
  private readonly prices: Price[] = [];
  private uses: { by: string; action: "review" | "price"; at: number }[] = [];
  private readonly answers = new Map<string, { command: string; result: ReviewsResult }>();
  private last = 0;
  private made = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  /**
   * What one signed-in person can do and read; null is a visitor who has passed the age screen. An account that has not joined
   * gets PEOPLE_NOT_JOINED here: for a read the route then asks as for a visitor, but never for `records`, which are nobody's but a member's.
   */
  as(accountId: string | null): ReviewsPort {
    return {
      run: (request) => answer(() => this.run(accountId, request)),
      read: <Q extends ReviewsQuery>(query: Q) => answer(() => this.read(accountId, query) as ReviewsRead<Q["view"]>),
    };
  }

  join(person: Pick<FakePerson, "accountId" | "memberId" | "handle" | "displayName"> & Partial<FakePerson>): FakePerson {
    const whole: FakePerson = { audience: "everyone", ageConfirmed: true, consent: "given", suspended: false, closed: false, disabled: false, ...person };
    this.people.push(whole);
    return whole;
  }

  /** Closes the open profile, which deletes its reviews and prices. */
  close(accountId: string): void {
    const person = this.reader(accountId);
    person.closed = true;
    for (const review of this.reviews) if (review.memberId === person.memberId) wipe(review);
    for (const price of this.prices) if (price.memberId === person.memberId) price.deleted = true;
  }

  addWine(wineId: string, producer: string, name: string, vintages: Record<string, Vintage> = {}): FakeWine {
    const wine = { wineId, producer, name, hidden: false };
    this.wines.set(wineId, wine);
    for (const [editionId, vintage] of Object.entries(vintages)) this.editions.set(editionId, { wineId, vintage });
    return wine;
  }

  /** Makes one page, or one vintage, part of another. Nothing moves: each read follows it. */
  merge(from: string, into: string): void {
    this.merged.set(from, into);
  }

  /** The time now, later than any it gave before. */
  private stamp(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }

  private newId(): string {
    this.made += 1;
    return `f4ce0000-0000-4000-8000-${String(this.made).padStart(12, "0")}`;
  }

  private standing(id: string): string {
    const into = this.merged.get(id);
    return into === undefined ? id : this.standing(into);
  }

  private place(editionId: string | null): string | null {
    return editionId === null ? null : this.standing(editionId);
  }

  private vintageOf(editionId: string | null): { editionId: string | null; vintage: Vintage } {
    const placed = this.place(editionId);
    return { editionId: placed, vintage: placed === null ? null : this.editions.get(placed)!.vintage };
  }

  /** The signed-in person's open profile. */
  private reader(accountId: string): FakePerson {
    const own = this.people.filter((person) => person.accountId === accountId);
    if (own.some((person) => person.disabled)) return refuse("SETUP_ACTOR_DISABLED");
    return own.find((person) => !person.closed) ?? refuse("PEOPLE_NOT_JOINED");
  }

  private writer(memberId: string): FakePerson {
    return this.people.find((person) => person.memberId === memberId)!;
  }

  private stands(memberId: string): boolean {
    const { closed, disabled, consent } = this.writer(memberId);
    return !closed && !disabled && consent !== "withdrawn";
  }

  /** `wine_now`: the page that stands and one of its vintages, or null. */
  private wineNow(wineId: string, editionId: string | null): { wineId: string; editionId: string | null } | null {
    const wine = this.wines.get(this.standing(wineId)), edition = this.place(editionId);
    if (!wine || wine.hidden) return null;
    if (edition !== null && this.standing(this.editions.get(edition)?.wineId ?? "") !== wine.wineId) return null;
    return { wineId: wine.wineId, editionId: edition };
  }

  /** The current review of each person for each vintage. */
  private current(keep: (review: Review) => boolean): Review[] {
    const newest = new Map<string, Review>();
    for (const review of this.reviews) {
      if (review.deleted || !keep(review)) continue;
      const key = `${review.memberId} ${this.standing(review.wineId)} ${this.place(review.editionId)}`, held = newest.get(key);
      if (!held || changed(held) < changed(review)) newest.set(key, review);
    }
    return [...newest.values()];
  }

  private ofWine(at: { wineId: string; editionId: string | null }) {
    return (one: { wineId: string; editionId: string | null }) =>
      this.standing(one.wineId) === at.wineId && (at.editionId === null || this.place(one.editionId) === at.editionId);
  }

  private byProducer(memberId: string, wineId: string): boolean {
    const names = [...this.wines.values()].filter((wine) => this.standing(wine.wineId) === wineId).map(({ producer }) => producer);
    return names.some((name) => this.staff.has(pair(memberId, name)));
  }

  private ratingOf(at: { wineId: string; editionId: string | null }): Rating {
    return averageOf(this.current(this.ofWine(at)).filter((review) => countsInRating({
      audience: review.audience, current: true, hidden: this.hidden.has(review.reviewId), writerStands: this.stands(review.memberId),
      byProducer: this.byProducer(review.memberId, at.wineId),
    })));
  }

  private opens(me: FakePerson | null, memberId: string, audience: Audience, hidden: boolean): boolean {
    const author = this.writer(memberId);
    return canSee({
      viewer: me === null ? "signed_out" : "member", own: me?.accountId === author.accountId, audience, hidden, deleted: author.closed || author.disabled,
      blocked: me !== null && (this.blocks.has(pair(me.accountId, author.accountId)) || this.blocks.has(pair(author.accountId, me.accountId))),
      withdrawn: author.consent === "withdrawn", follows: me !== null && this.follows.has(pair(me.memberId, memberId)),
    });
  }

  private rowOf(me: FakePerson | null, review: Review): ReviewRow {
    const { memberId, handle, displayName, closed, disabled, consent } = this.writer(review.memberId);
    const author: Person = closed || disabled ? { state: "former" } : consent === "withdrawn" ? { state: "hidden", memberId } : { state: "member", memberId, handle, displayName };
    const { reviewId, halfStars, text, writtenAt, changedAt } = review;
    return {
      reviewId, ...this.vintageOf(review.editionId), halfStars, text, writtenAt, changedAt, byProducer: this.byProducer(memberId, this.standing(review.wineId)),
      author, own: me?.memberId === memberId ? review.audience : null,
    };
  }

  private readonly markOf = (review: Review) => `${review.writtenAt} ${review.reviewId}`;

  private pricesOf(at: { wineId: string; editionId: string | null }): Price[] {
    return this.prices.filter((price) => !price.deleted && !this.hidden.has(price.priceId) && this.stands(price.memberId) && this.ofWine(at)(price));
  }

  private recent(prices: Price[]): Price[] {
    const day = new Date(this.clock());
    day.setUTCFullYear(day.getUTCFullYear() - PRICE_YEARS);
    return prices.filter(({ seenOn }) => seenOn >= dayOf(day.getTime()));
  }

  private read(accountId: string | null, input: unknown): ReviewsRead<ReviewsView> {
    const parsed = reviewsQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("REVIEWS_REQUEST_INVALID");
    const query = parsed.data, me = accountId === null ? null : this.reader(accountId);
    if (query.view === "records") return me ? this.recordsOf(me, query.after) : refuse("SETUP_AUTH_REQUIRED");
    if (me && !me.ageConfirmed) return refuse("PEOPLE_AGE_NEEDED");
    if (query.view === "totals") {
      return { rows: query.wineIds.flatMap((wineId) => {
        const at = this.wineNow(wineId, null);
        if (at === null) return [];
        const prices = rangesOf(this.recent(this.pricesOf(at)), () => "").map(({ first, low, high, count }) => ({ currency: first.price.currency, low, high, count }));
        return [{ wineId, rating: this.ratingOf(at), prices: prices.sort((one, other) => other.count - one.count || newestFirst(other.currency, one.currency)) }];
      }) };
    }
    if (query.view === "person") {
      const person = this.people.find(({ memberId }) => memberId === query.memberId);
      if (!person || !this.opens(me, person.memberId, person.audience, false)) return refuse("REVIEWS_NOT_FOUND");
      const seen = this.current(({ memberId }) => memberId === person.memberId).filter((review) => this.opens(me, review.memberId, review.audience, this.hidden.has(review.reviewId)));
      const { rows, next } = pageOf(seen, this.markOf, query.after);
      return { memberId: person.memberId, rows: rows.map((review) => ({ ...this.rowOf(me, review), wine: this.named(review) })), next };
    }
    const at = this.wineNow(query.wineId, query.editionId ?? null) ?? refuse("REVIEWS_WINE_NOT_FOUND");
    if (query.view === "prices") {
      const all = this.pricesOf(at), { rows, next } = pageOf(all, ({ seenOn, priceId }) => `${seenOn} ${priceId}`, query.after);
      const ranges = rangesOf(this.recent(all), ({ editionId }) => String(this.place(editionId)))
        .map(({ first, low, high, count }) => ({ ...this.vintageOf(first.editionId), currency: first.price.currency, low, high, count }));
      const place = ({ vintage }: { vintage: Vintage }) => (vintage === null ? -1 : vintage === "non_vintage" ? 0 : vintage);
      ranges.sort((one, other) => place(other) - place(one) || other.count - one.count || newestFirst(other.currency, one.currency));
      return {
        ...at, ranges, next,
        rows: rows.map(({ priceId, editionId, price, shop, seenOn, memberId }) => ({ priceId, ...this.vintageOf(editionId), price, shop, seenOn, own: me?.memberId === memberId })),
      };
    }
    const all = this.current(this.ofWine(at));
    const seen = all.filter((review) => this.opens(me, review.memberId, review.audience, this.hidden.has(review.reviewId))
      && !(me && this.mutes.has(pair(me.accountId, this.writer(review.memberId).accountId))));
    const { rows, next } = pageOf(seen, this.markOf, query.after);
    const mine = all.find((review) => review.memberId === me?.memberId && this.place(review.editionId) === at.editionId);
    return { ...at, rating: this.ratingOf(at), mine: mine ? this.ownOf(me, mine) : null, rows: rows.map((review) => this.rowOf(me, review)), next };
  }

  /** Each row with its mark: the moment and the id, then the version, which puts a review before its earlier versions. */
  private recordsOf(me: FakePerson, after: string | undefined): ReviewsRead<"records"> {
    const isMine = (one: Review | Price) => one.memberId === me.memberId && !one.deleted, current = new Set(this.current(isMine));
    const about = (one: Review | Price, id: string) => ({ wineId: one.wineId, editionId: one.editionId, wine: this.named(one), hidden: this.hidden.has(id) });
    const marked = (at: string, id: string, version: number, row: ReviewsRecord) => ({ mark: `${at} ${id} ${String(version).padStart(9, "0")}`, row });
    const reviews = this.reviews.filter(isMine).flatMap((review) => {
      const { reviewId, halfStars, text, audience, writtenAt, changedAt, earlier } = review;
      return [
        marked(writtenAt, reviewId, earlier.length + 1, { kind: "review", reviewId, ...about(review, reviewId), halfStars, text, audience, writtenAt, changedAt, current: current.has(review) }),
        ...earlier.map((version, index) => marked(writtenAt, reviewId, earlier.length - index, { kind: "earlier_version", reviewId, ...version })),
      ];
    });
    const prices = this.prices.filter(isMine).map((held) => {
      const { priceId, price, shop, seenOn, addedAt } = held;
      return marked(addedAt, priceId, 1, { kind: "price", priceId, ...about(held, priceId), price, shop, seenOn, addedAt });
    });
    const { rows, next } = pageOf([...reviews, ...prices], ({ mark }) => mark, after, RECORDS_CURSOR);
    return { rows: rows.map(({ row }) => row), next };
  }

  private named(one: Pick<Review, "wineId" | "editionId">): NamedWine | null {
    const at = this.wineNow(one.wineId, one.editionId);
    if (at === null) return null;
    const { producer, name } = this.wines.get(at.wineId)!;
    return { wineId: at.wineId, producer, name, style: null, ...this.vintageOf(at.editionId) };
  }

  private ownOf(me: FakePerson | null, review: Review): OwnReview {
    const { author: _author, own: _own, ...row } = this.rowOf(me, review);
    return { ...row, audience: review.audience, hidden: this.hidden.has(review.reviewId), earlier: review.earlier.slice(0, 20) };
  }

  private run(accountId: string | null, input: unknown): ReviewsResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = reviewsRequestSchema.safeParse(input);
    const dayAhead = (command: ReviewsCommand) => command.kind === "add_price" && command.seenOn > dayOf(this.clock() + 14 * HOUR);
    if (!parsed.success || dayAhead(parsed.data.command)) return refuse("REVIEWS_REQUEST_INVALID");
    const { command, operationKey } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const me = this.reader(accountId), key = pair(accountId, operationKey), first = this.answers.get(key), asked = JSON.stringify(command);
    if (first) return first.command === asked ? { ...first.result, replayed: true } : refuse("REVIEWS_KEY_CONFLICT");
    const result = { version: 1 as const, operationKey, replayed: false, ...this.carryOut(me, command) };
    this.answers.set(key, { command: asked, result });
    return result;
  }

  private carryOut(me: FakePerson, command: ReviewsCommand) {
    if (command.kind === "write_review") return { kind: command.kind, ...this.write(me, command) };
    if (command.kind === "add_price") {
      this.assertCanAct(me, "price");
      const { price, shop, seenOn } = command, at = this.wineNow(command.wineId, command.editionId) ?? refuse("REVIEWS_WINE_NOT_FOUND"), priceId = this.newId();
      this.prices.push({ priceId, memberId: me.memberId, ...at, price, shop, seenOn, addedAt: this.stamp(), deleted: false });
      this.used(me, "price");
      return { kind: command.kind, priceId, outcome: "done" as const };
    }
    if (command.kind === "delete_price") {
      const { priceId } = command, held = this.prices.find((price) => price.priceId === priceId && price.memberId === me.memberId) ?? refuse("REVIEWS_NOT_FOUND");
      const outcome = held.deleted ? "unchanged" as const : "done" as const;
      held.deleted = true;
      return { kind: command.kind, priceId, outcome };
    }
    const { reviewId } = command, held = this.reviews.find((review) => review.reviewId === reviewId && review.memberId === me.memberId) ?? refuse("REVIEWS_NOT_FOUND");
    if (held.deleted) return { kind: command.kind, reviewId, outcome: "unchanged" as const };
    for (const review of this.reviews) if (this.same(review, me, held.wineId, held.editionId)) wipe(review);
    return { kind: command.kind, reviewId, outcome: "done" as const };
  }

  private same(review: Review, me: FakePerson, wineId: string, editionId: string | null): boolean {
    return !review.deleted && review.memberId === me.memberId && this.standing(review.wineId) === this.standing(wineId) && this.place(review.editionId) === this.place(editionId);
  }

  private write(me: FakePerson, { wineId, editionId, halfStars, text, audience }: Extract<ReviewsCommand, { kind: "write_review" }>) {
    this.assertCanAct(me, "review");
    const at = this.wineNow(wineId, editionId) ?? refuse("REVIEWS_WINE_NOT_FOUND");
    this.used(me, "review");
    const [held] = this.current((review) => this.same(review, me, wineId, editionId));
    if (!held) {
      const reviewId = this.newId();
      this.reviews.push({ reviewId, memberId: me.memberId, ...at, audience, halfStars, text, writtenAt: this.stamp(), changedAt: null, earlier: [], deleted: false });
      return { reviewId, outcome: "done" as const };
    }
    const { reviewId } = held, others = held.halfStars !== halfStars || held.text !== text;
    if (!others && held.audience === audience) return { reviewId, outcome: "unchanged" as const };
    if (others) {
      held.earlier.unshift({ halfStars: held.halfStars, text: held.text, at: held.changedAt ?? held.writtenAt });
      Object.assign(held, { halfStars, text, changedAt: this.stamp() });
    }
    held.audience = audience;
    return { reviewId, outcome: "done" as const };
  }

  private used(me: FakePerson, action: "review" | "price"): void {
    this.uses.push({ by: me.accountId, action, at: this.clock() });
  }

  private assertCanAct(me: FakePerson, action: "review" | "price"): void {
    this.uses = this.uses.filter(({ at }) => this.clock() - at < HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: true, ageConfirmed: me.ageConfirmed, consented: me.consent === "given", suspended: me.suspended, switchedOn: this.switches[action],
      underAllowance: this.uses.filter((use) => use.by === me.accountId && use.action === action).length < REVIEWS_HOURLY_ALLOWANCES[action],
    });
    if (refusal === null) return;
    if (!isReviewsRefusal(refusal)) throw new Error(refusal);
    refuse(refusal);
  }
}

function wipe(review: Review): void {
  Object.assign(review, { deleted: true, text: null, earlier: [] });
}
