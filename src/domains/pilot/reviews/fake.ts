import { personSchema, type Person } from "@/domains/pilot/people/port";
import { actRefusal, canSee, reviewRefusal, type SeeFacts } from "@/domains/pilot/safety/port";
import type { NamedWine, PickedWine } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  isCounted, isOnlyNarrower, REVIEW_HOURLY_ALLOWANCE, REVIEW_PAGE, reviewQuerySchema, reviewRequestSchema, totalOf,
  type OwnReview, type Review, type ReviewAnswer, type ReviewCommand, type ReviewQuery, type ReviewRead, type ReviewRequest,
  type ReviewResult, type ReviewsPort, type ReviewView, type Said, type Statement, type Total,
} from "./port";

/**
 * The reviews port in memory, for tests and local screens until the Reviews migration is connected. It follows the rules that
 * `port.ts` gives the database. It is never a production adapter.
 */

/** One profile, as the People and Safety lanes know it. Someone who left and joined again has two, with one account. */
export type FakeMember = {
  accountId: string; memberId: string; handle: string; displayName: string;
  /** Each of these is no unless a test says otherwise. The fake reads them again on every call. */
  closed?: boolean; turnedOff?: boolean; ageMissing?: boolean; suspended?: boolean; moderator?: boolean; nameHidden?: boolean;
  /** "given" unless a test says otherwise. */
  consent?: "given" | "outdated" | "withdrawn";
};
/** What the other lanes answer. People are named by account, unless it says member id. Without an answer: yes for `opensProfile`, no for the others. */
export type FakeReviewsOptions = {
  members: readonly FakeMember[];
  /** The page and vintage that stand now, with their names, also while the page is hidden. Null when there is no such page or vintage. */
  wine(picked: PickedWine): NamedWine | null;
  /** A moderator hid the page. */
  wineHidden?(wineId: string): boolean;
  opensProfile?(viewer: string | null, memberId: string): boolean;
  follows?(viewer: string, writer: string): boolean;
  /** Either of the two blocked the other. */
  blocked?(one: string, other: string): boolean;
  muted?(viewer: string, writer: string): boolean;
  hidden?(reviewId: string): boolean;
  /** `on_wine_team`: at any moment since, under this very member id. */
  onWineTeam?(memberId: string, wineId: string, since: string): boolean;
  /** Milliseconds since 1970. */
  now?(): number;
};
export type FakeReviews = {
  /** The port for one signed-in account, or for a visitor who has passed the age check. */
  as(accountId: string | null): ReviewsPort;
  /** Whether new and changed reviews are taken. In the database the kind lands switched off. */
  switchedOn: boolean;
};

type Version = Said & { savedAt: string };
type Row = PickedWine & { reviewId: string; memberId: string; writtenAt: string; /** Empty once it is deleted. */ versions: Version[] };
type Claim = PickedWine & Omit<Statement, "wine"> & { withdrawn: boolean };

const HOUR = 3_600_000;
class Refused extends Error {}
const refuse = (code: string): never => { throw new Refused(code); };
async function answer<T>(work: () => T): Promise<ReviewAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) }; // a copy, so nobody can change what is stored
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.message };
    throw error;
  }
}
const newest = (row: Row) => row.versions[row.versions.length - 1];
const isSame = (one: Said, other: Said) => one.halfStars === other.halfStars && one.note === other.note;

/** Largest key first. `after` is the last key the reader has seen, so rows that come or go in between move no other row. */
function pageOf<T>(rows: { key: string; row: T }[], after: string | undefined): { rows: T[]; next: string | null } {
  const rest = rows.filter(({ key }) => after === undefined || key < after).sort((a, b) => (a.key < b.key ? 1 : -1));
  return { rows: rest.slice(0, REVIEW_PAGE).map(({ row }) => row), next: rest.length > REVIEW_PAGE ? rest[REVIEW_PAGE - 1].key : null };
}

export function createFakeReviews(options: FakeReviewsOptions): FakeReviews {
  const rows: Row[] = [];
  const claims: Claim[] = [];
  const answers = new Map<string, { command: string; result: ReviewResult }>();
  const uses: { accountId: string; time: number }[] = [];
  let latest = 0;

  const now = () => options.now?.() ?? Date.now();
  /** No two things happen at the same microsecond. */
  function stamp(): string {
    latest = Math.max(now() * 1000, latest + 1);
    return `${new Date(Math.floor(latest / 1000)).toISOString().slice(0, -1)}${String(latest % 1000).padStart(3, "0")}Z`;
  }
  const memberOf = (memberId: string) => options.members.find((member) => member.memberId === memberId)!;
  const accountOf = (row: Row) => memberOf(row.memberId).accountId;
  const openProfile = (accountId: string | null) => options.members.find((member) => member.accountId === accountId && !member.closed) ?? null;
  /** `joined` in People's `standing`. */
  const isJoined = (member: FakeMember) => !member.closed && !member.turnedOff;
  const isOff = (accountId: string) => options.members.some((member) => member.accountId === accountId && member.turnedOff);

  /** `name_wine`. */
  function openWine(picked: PickedWine): NamedWine | null {
    const wine = options.wine(picked);
    return wine && options.wineHidden?.(wine.wineId) ? null : wine;
  }
  /**
   * Every review of one member for the wine and vintage that stand now, the one saved last first. The others are set aside behind
   * it. A hidden page changes nothing here: what is set aside must not come forward while it is hidden, or when it is back.
   */
  const pile = (memberId: string, wine: PickedWine) => rows.filter((row) => {
    const at = row.memberId === memberId && row.versions.length > 0 ? options.wine(row) : null;
    return at?.wineId === wine.wineId && at.editionId === wine.editionId;
  }).sort((a, b) => (newest(a).savedAt < newest(b).savedAt ? 1 : -1));
  const pileOf = (row: Row) => pile(row.memberId, options.wine(row)!);
  const isCurrent = (row: Row) => pileOf(row)[0] === row;
  const isHidden = (row: Row) => options.hidden?.(row.reviewId) === true;
  /** When the stars or the note last changed. */
  const saidAt = ({ versions }: Row) => versions.findLast((version, i) => i === 0 || !isSame(version, versions[i - 1]))!.savedAt;

  function facts(viewer: string | null, row: Row): SeeFacts {
    const writer = memberOf(row.memberId), reader = openProfile(viewer);
    return {
      viewer: viewer === null ? "signed_out" : reader && !reader.ageMissing ? "member" : "not_joined",
      own: writer.accountId === viewer, audience: newest(row).audience, hidden: isHidden(row), deleted: false,
      blocked: viewer !== null && options.blocked?.(viewer, writer.accountId) === true, withdrawn: writer.consent === "withdrawn",
      follows: viewer !== null && !writer.closed && options.follows?.(viewer, writer.accountId) === true,
    };
  }
  function nameOf(member: FakeMember): Person {
    const { memberId, handle, displayName, nameHidden, consent } = member;
    if (!isJoined(member)) return { state: "former" };
    return nameHidden || consent === "withdrawn" ? { state: "hidden", memberId } : personSchema.parse({ state: "member", memberId, handle, displayName });
  }
  const byProducer = (row: Row, { wineId }: PickedWine) => options.onWineTeam?.(row.memberId, wineId, saidAt(row)) === true;
  function counts(row: Row, wine: PickedWine): boolean {
    const writer = memberOf(row.memberId);
    return isCounted({
      audience: newest(row).audience, current: isCurrent(row), gone: isHidden(row), byProducer: byProducer(row, wine),
      writerStands: isJoined(writer) && writer.consent !== "withdrawn",
    });
  }

  /** The reviews of open pages that aren't deleted, each with the page and vintage that stand now. */
  const standing = () => rows.flatMap((row) => {
    const wine = row.versions.length > 0 ? openWine(row) : null;
    return wine ? [{ row, wine }] : [];
  });
  function totals({ wineId, editionId }: PickedWine): { wine: Total; vintage: Total | null } {
    const counted = standing().filter(({ row, wine }) => wine.wineId === wineId && counts(row, wine));
    const total = (of: typeof counted) => totalOf(of.map(({ row }) => ({ memberId: row.memberId, halfStars: newest(row).halfStars, saidAt: saidAt(row) })));
    return { wine: total(counted), vintage: editionId === null ? null : total(counted.filter(({ wine }) => wine.editionId === editionId)) };
  }
  /** The current reviews that this reader may see, among those that `wanted` picks. */
  function shown(viewer: string | null, after: string | undefined, wanted: (row: Row, wine: NamedWine) => boolean): { rows: Review[]; next: string | null } {
    const seen = standing().filter(({ row, wine }) => wanted(row, wine) && isCurrent(row) && canSee(facts(viewer, row)));
    return pageOf(seen.map(({ row, wine }) => {
      const { reviewId, memberId, writtenAt } = row, { halfStars, note, audience } = newest(row), changed = saidAt(row), isMine = accountOf(row) === viewer;
      return { key: `${writtenAt}_${reviewId}`, row: {
        reviewId, wine, writer: nameOf(memberOf(memberId)), isMine, halfStars, note, writtenAt, audience: isMine ? audience : null,
        editedAt: changed === writtenAt ? null : changed, byProducer: byProducer(row, wine), counted: counts(row, wine),
      } };
    }), after);
  }

  function ownAt(viewer: string | null, wine: PickedWine): OwnReview | null {
    const me = openProfile(viewer);
    const row = me ? pile(me.memberId, wine)[0] : undefined;
    if (!row) return null;
    const { reviewId, writtenAt, versions } = row;
    return isHidden(row) ? { state: "hidden", reviewId } : {
      state: "shown", reviewId, version: versions.length, writtenAt, ...newest(row), byProducer: byProducer(row, wine), counted: counts(row, wine),
    };
  }

  function save(accountId: string, { base, halfStars, note, audience, ...picked }: Extract<ReviewCommand, { kind: "save" }>) {
    const me = openProfile(accountId) ?? refuse("PEOPLE_NOT_JOINED");
    const { wineId, editionId } = openWine(picked) ?? refuse("WINES_NOT_FOUND");
    const row = pile(me.memberId, { wineId, editionId }).at(0);
    if (row?.reviewId !== base?.reviewId || row?.versions.length !== base?.version) return refuse("REVIEW_STALE");
    if (row && isHidden(row)) return refuse("REVIEW_HIDDEN");
    const said = { halfStars, note, audience }, before = row && newest(row);
    const done = (outcome: "done" | "unchanged", { reviewId, versions }: Row) => ({ kind: "save", outcome, reviewId, reviewVersion: versions.length }) as const;
    if (row && before && isSame(before, said) && before.audience === audience) return done("unchanged", row);
    if (!before || !isOnlyNarrower(before, said)) {
      const recent = uses.filter((use) => use.accountId === accountId && now() - use.time < HOUR);
      const refusal = actRefusal({
        signedIn: true, joined: true, ageConfirmed: !me.ageMissing, consented: (me.consent ?? "given") === "given", suspended: me.suspended === true,
        switchedOn: fake.switchedOn, underAllowance: recent.length < REVIEW_HOURLY_ALLOWANCE.review,
      });
      if (refusal) return refuse(refusal);
      uses.push({ accountId, time: now() });
    }
    const savedAt = stamp();
    if (row) {
      row.versions.push({ ...said, savedAt });
      return done("done", row);
    }
    const made: Row = { reviewId: crypto.randomUUID(), memberId: me.memberId, wineId, editionId, writtenAt: savedAt, versions: [{ ...said, savedAt }] };
    rows.push(made);
    return done("done", made);
  }

  /** A review of the caller's, also under an earlier profile, with those that are set aside behind it. */
  function ownPile(accountId: string, reviewId: string): Row[] {
    const row = rows.find((one) => one.reviewId === reviewId && accountOf(one) === accountId) ?? refuse("REVIEW_NOT_FOUND");
    return row.versions.length > 0 && isCurrent(row) ? pileOf(row) : [row];
  }

  /** The desk's own checks. */
  function assertModerates(accountId: string): void {
    const me = openProfile(accountId);
    const refusal = reviewRefusal({
      joined: me !== null, ageConfirmed: !me?.ageMissing, moderator: me?.moderator === true, suspended: me?.suspended === true, reported: true, party: false,
    });
    if (refusal) refuse(refusal);
  }
  /** They have no part in that wine. */
  function assertNoParty(accountId: string, { wineId }: PickedWine): void {
    if (options.onWineTeam?.(openProfile(accountId)!.memberId, wineId, stamp())) refuse("REVIEW_OWN_WINE");
  }

  function act(accountId: string, command: ReviewCommand) {
    switch (command.kind) {
      case "save": return save(accountId, command);
      case "delete": {
        const gone = ownPile(accountId, command.reviewId), outcome = gone[0].versions.length > 0 ? "done" as const : "unchanged" as const;
        for (const row of gone) row.versions = [];
        return { ...command, outcome };
      }
      case "add_statement": {
        const { kind, wineId, editionId, ...said } = command;
        assertModerates(accountId);
        const page = openWine({ wineId, editionId }) ?? refuse("WINES_NOT_FOUND");
        assertNoParty(accountId, page);
        if (said.saidOn !== null && said.saidOn > new Date(now()).toISOString()) return refuse("REVIEW_REQUEST_INVALID");
        const statementId = crypto.randomUUID();
        claims.push({ wineId: page.wineId, editionId: page.editionId, ...said, statementId, addedAt: stamp(), withdrawn: false });
        return { kind, statementId };
      }
      case "withdraw_statement": {
        assertModerates(accountId);
        const claim = claims.find((one) => one.statementId === command.statementId) ?? refuse("REVIEW_NOT_FOUND");
        assertNoParty(accountId, options.wine(claim)!);
        const outcome = claim.withdrawn ? "unchanged" as const : "done" as const;
        claim.withdrawn = true;
        return { ...command, outcome };
      }
    }
  }

  function run(accountId: string | null, input: ReviewRequest): ReviewResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = reviewRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("REVIEW_REQUEST_INVALID");
    const { command, operationKey } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    if (isOff(accountId)) return refuse("SETUP_ACTOR_DISABLED");
    const key = `${accountId}/${operationKey}`, sent = JSON.stringify(command);
    const known = answers.get(key);
    if (known) return known.command === sent ? { ...known.result, replayed: true } : refuse("REVIEW_KEY_CONFLICT");
    const result: ReviewResult = { version: 1, operationKey, replayed: false, ...act(accountId, command) };
    answers.set(key, { command: sent, result });
    return result;
  }

  function readMine(accountId: string | null, { review, after }: Extract<ReviewQuery, { view: "mine" }>): ReviewRead<"mine"> {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    if (isOff(accountId)) return refuse("SETUP_ACTOR_DISABLED");
    const wanted = review === undefined ? rows.filter((row) => accountOf(row) === accountId) : ownPile(accountId, review);
    return { version: 1, view: "mine", accountId, ...pageOf(wanted.flatMap((row) => row.versions.map((said, i) => ({
      key: `${said.savedAt}_${row.reviewId}`, row: {
        reviewId: row.reviewId, version: i + 1, wine: openWine(row), ...said, hidden: isHidden(row), former: memberOf(row.memberId).closed === true,
        state: i + 1 === row.versions.length && isCurrent(row) ? "current" as const : "earlier" as const,
      },
    }))), after) };
  }

  function read(accountId: string | null, input: ReviewQuery): ReviewRead<ReviewView> {
    const parsed = reviewQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("REVIEW_REQUEST_INVALID");
    const query = parsed.data;
    if (query.view === "mine") return readMine(accountId, query);
    // An account that is off or has not joined reads as a visitor. A member never does, or a block could be got round.
    const me = accountId === null || isOff(accountId) ? null : openProfile(accountId), reader = me?.accountId ?? null;
    if (query.view === "person") {
      const { member: memberId } = query, own = me?.memberId === memberId;
      if (me?.ageMissing && !own) return refuse("PEOPLE_AGE_NEEDED");
      const member = options.members.find((one) => one.memberId === memberId && isJoined(one)) ?? refuse("REVIEW_NOT_FOUND");
      const isShut = member.nameHidden || member.consent === "withdrawn" || (reader !== null && options.blocked?.(reader, member.accountId));
      if (!own && (isShut || options.opensProfile?.(reader, memberId) === false)) return refuse("REVIEW_NOT_FOUND");
      return { version: 1, view: "person", accountId: reader, memberId, ...shown(reader, query.after, (row) => row.memberId === memberId) };
    }
    if (me?.ageMissing) return refuse("PEOPLE_AGE_NEEDED");
    const wine = openWine({ wineId: query.wine, editionId: query.edition ?? null }) ?? refuse("WINES_NOT_FOUND"), { wineId, editionId } = wine;
    const isAsked = (one: NamedWine) => one.wineId === wineId && (editionId === null || one.editionId === editionId);
    if (query.view === "statements") {
      const open = claims.flatMap(({ withdrawn, wineId: page, editionId: vintage, ...claim }) => {
        const about = withdrawn ? null : openWine({ wineId: page, editionId: vintage });
        // "!" comes before "-" and every digit: a month before its days, and no date before every year.
        return about && isAsked(about) ? [{ key: `${claim.saidOn ?? ""}!${claim.statementId}`, row: { ...claim, wine: about } }] : [];
      });
      return { version: 1, view: "statements", wine, ...pageOf(open, query.after) };
    }
    const isMuted = (row: Row) => reader !== null && options.muted?.(reader, accountOf(row)) === true;
    return {
      version: 1, view: "wine", wine, accountId: reader, totals: totals({ wineId, editionId }), mine: ownAt(reader, { wineId, editionId }),
      ...shown(reader, query.after, (row, at) => isAsked(at) && !isMuted(row)),
    };
  }

  const fake: FakeReviews = {
    switchedOn: true,
    as: (accountId) => ({
      run: (request) => answer(() => run(accountId, request)),
      read: <Q extends ReviewQuery>(query: Q) => answer(() => read(accountId, query) as ReviewRead<Q["view"]>),
    }),
  };
  return fake;
}
