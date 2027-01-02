import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  availableActions, canReport, canSee, CLOSING_ACTIONS, HOURLY_ALLOWANCES, isUnsigned, reviewRefusal, safetyRequestSchema, SHARED_KINDS,
  type Audience, type Decision, type ItemKind, type ReportedItem, type SafetyAnswer, type SafetyCommand, type SafetyPort,
  type SafetyQuery, type SafetyRead, type SafetyRefusalCode, type SafetyResult, type SafetyView, type SeeFacts,
} from "./port";

/**
 * The safety port in memory, for screens and tests until 0199 lands. It is not a permission boundary and keeps nothing.
 * Accounts stand in for actors. Other lanes' tables are stood in by `profiles`, `items` and `follows`, which a test or a
 * demo fills in directly; what a person does through the port goes through `as(accountId)`.
 */
export type FakeProfile = {
  accountId: string; memberId: string; handle: string; displayName: string; audience: Audience;
  ageConfirmed: boolean; consentWithdrawn: boolean; closed: boolean; /** Without one it was closed before everything. */ closedAt?: string; disabled: boolean; joinedAt: string;
};
export type FakeItem = {
  kind: ItemKind; id: string; /** The member id of the person who wrote it, or last changed it. */ writer: string | null;
  audience: Audience; text: string; photoIds: string[]; madeAt: string; deleted: boolean;
  /** The producer's page that readers see on it in place of the writer. */ asPage: { pageId: string; name: string } | null; /** The accounts behind its page or club. */ team: string[];
  /** For a kind with a rule of its own, such as a message: the accounts it lets in, and unless the kind is shared its writer. */ insiders: string[] | null;
};

type Held = { memberId: string; name: { handle: string; displayName: string } | null; at: string };
type Report = {
  reportId: string; number: number; item: ReportedItem; by: string; reason: Extract<SafetyCommand, { kind: "report" }>["reason"];
  note: string | null; at: string; text: string; photoIds: string[]; writer: string | null; closedBy: string | null;
};
type Ruling = {
  decisionId: string; item: ReportedItem; decision: Decision; note: string; at: string; until: string | null;
  /** The member id that decided, never a later one of the same person. */ by: string;
  /** The account that wrote the item. Null for a kind in `SHARED_KINDS`. */ about: string | null;
};

class Refused extends Error {
  constructor(readonly code: SafetyRefusalCode) { super(code); }
}
const refuse = (code: SafetyRefusalCode): never => { throw new Refused(code); };
async function answer<T>(work: () => T): Promise<SafetyAnswer<T>> {
  try {
    // A copy, so that nothing a caller does to an answer changes what is held here.
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

/** Their own rule says who gets in, never the four audiences alone. */
const CLOSED_KINDS: ReadonlySet<ItemKind> = new Set(["storage_unit", "message", "event_note", "listing_enquiry"]);
const PAGE = 50;
const HOUR = 3_600_000_000;
const pair = (from: string, to: string) => `${from} ${to}`;
const same = (one: ReportedItem, other: ReportedItem) => one.kind === other.kind && one.id === other.id;
const isShared = (kind: ItemKind) => (SHARED_KINDS as readonly ItemKind[]).includes(kind);
const ruleOf = (decision: Decision) => ("rule" in decision ? decision.rule : null);
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;

/** Rows in the order of their keys, `after` the last key the caller has seen. A row that came or went in between moves no other row. */
function pageOf<T>(rows: { key: string; row: T }[], after: string | undefined, order: "oldest" | "newest"): { rows: T[]; next: string | null } {
  const sign = order === "oldest" ? 1 : -1;
  const compare = (one: string, other: string) => (one === other ? 0 : one < other ? -sign : sign);
  const rest = rows.filter(({ key }) => after === undefined || compare(key, after) > 0).sort((one, other) => compare(one.key, other.key));
  return { rows: rest.slice(0, PAGE).map(({ row }) => row), next: rest.length > PAGE ? rest[PAGE - 1].key : null };
}

export class FakeSafety {
  /** By member id. A person who closes a profile and joins again has two, with one account. */
  readonly profiles = new Map<string, FakeProfile>();
  /** Key: follower, then followed, both member ids. Closing a profile ends its follows: whoever sets `closed` deletes them here. */
  readonly follows = new Map<string, "accepted" | "waiting">();
  readonly moderators = new Set<string>();
  private readonly items: FakeItem[] = [];
  /** Key: the account that blocks, then the member id it blocked. Mutes too. */
  private readonly blocks = new Map<string, Held>();
  private readonly mutes = new Map<string, Held>();
  private readonly reports: Report[] = [];
  private readonly rulings: Ruling[] = [];
  private readonly reportUses: { by: string; action: "report" | "moderate"; micros: number }[] = [];
  private readonly answers = new Map<string, { command: string; result: SafetyResult }>();
  private last = 0;

  constructor(private readonly clock: () => number = Date.now, private readonly newId: () => string = () => crypto.randomUUID()) {}

  /** What one signed-in person can do and read; null is a visitor. */
  as(accountId: string | null): SafetyPort {
    return {
      run: (request) => answer(() => this.run(accountId, request)),
      read: <Q extends SafetyQuery>(query: Q) => answer(() => this.read(accountId, query) as SafetyRead<Q["view"]>),
    };
  }

  join(person: Pick<FakeProfile, "accountId" | "memberId" | "handle" | "displayName"> & Partial<FakeProfile>): FakeProfile {
    const profile = { audience: "followers" as const, ageConfirmed: true, consentWithdrawn: false, closed: false, disabled: false, joinedAt: this.stamp(), ...person };
    this.profiles.set(profile.memberId, profile);
    return profile;
  }

  put(item: Pick<FakeItem, "kind" | "id" | "writer" | "text"> & Partial<FakeItem>): FakeItem {
    const whole = { audience: "members" as const, photoIds: [], madeAt: this.stamp(), deleted: false, asPage: null, team: [], insiders: null, ...item };
    this.items.push(whole);
    return whole;
  }

  /** `can_see`, for an account or a visitor. An unknown item reads as a missing one. */
  sees(viewer: string | null, item: { kind: ItemKind; id: string }): boolean {
    const found = this.find(item);
    return found !== null && this.letsIn(found, viewer) && canSee(this.facts(viewer, found));
  }

  private letsIn({ kind, writer, insiders }: FakeItem, viewer: string | null): boolean {
    if (insiders === null && !CLOSED_KINDS.has(kind)) return true;
    // Whoever last changed a shared thing has no right of their own to it. Only its owner ever sees a storage map.
    return viewer !== null && ((!isShared(kind) && viewer === this.accountOf(writer)) || (kind !== "storage_unit" && insiders?.includes(viewer) === true));
  }

  private stamp(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }

  private now(): number {
    return Math.max(this.clock() * 1000, this.last);
  }

  find({ kind, id }: { kind: ItemKind; id: string }): FakeItem | null {
    if (kind !== "member_profile") return this.items.find((item) => item.kind === kind && item.id === id) ?? null;
    const profile = this.profiles.get(id);
    return profile ? {
      kind, id, writer: id, audience: profile.audience, text: `@${profile.handle}\n${profile.displayName}`, photoIds: [],
      madeAt: profile.joinedAt, deleted: profile.closed, asPage: null, team: [], insiders: null,
    } : null;
  }

  private openProfile(accountId: string): FakeProfile | null {
    return [...this.profiles.values()].find((profile) => profile.accountId === accountId && !profile.closed) ?? null;
  }

  private accountOf(memberId: string | null): string | null {
    return memberId === null ? null : this.profiles.get(memberId)?.accountId ?? null;
  }

  /** Under every member id the two have had. */
  private endFollows(from: string, to: string): void {
    for (const key of this.follows.keys()) {
      const [follower, followed] = key.split(" ");
      if (this.accountOf(follower) === from && this.accountOf(followed) === to) this.follows.delete(key);
    }
  }

  /** Whether one account blocked the other, under any member id the other has had. */
  private hasBlocked(one: string, other: string): boolean {
    return [...this.profiles.values()].some((profile) => profile.accountId === other && this.blocks.has(pair(one, profile.memberId)));
  }

  private blocked(one: string | null, other: string | null): boolean {
    return one !== null && other !== null && (this.hasBlocked(one, other) || this.hasBlocked(other, one));
  }

  private isHidden(item: { kind: ItemKind; id: string }): boolean {
    const latest = this.rulings.findLast((ruling) => ruling.item.kind === item.kind && ruling.item.id === item.id
      && ["hide", "restore"].includes(ruling.decision.action));
    return latest?.decision.action === "hide";
  }

  private facts(viewer: string | null, item: FakeItem): SeeFacts {
    const reader = viewer === null ? null : this.openProfile(viewer);
    const writer = item.writer === null ? null : this.profiles.get(item.writer) ?? null;
    const nobodys = isShared(item.kind) || item.asPage !== null;
    return {
      viewer: viewer === null ? "signed_out" : reader?.ageConfirmed ? "member" : "not_joined",
      own: !isShared(item.kind) && writer !== null && writer.accountId === viewer,
      audience: item.audience, hidden: this.isHidden(item), deleted: item.deleted,
      blocked: !nobodys && this.blocked(viewer, writer?.accountId ?? null),
      withdrawn: !nobodys && writer?.consentWithdrawn === true,
      follows: !nobodys && writer !== null && this.follows.get(pair(reader?.memberId ?? "", writer.memberId)) === "accepted",
    };
  }

  /** Every suspension of this account that still runs. One lift ends them all. */
  private suspensions(accountId: string | null) {
    const about = this.rulings.filter((ruling) => accountId !== null && ruling.about === accountId);
    const lifted = about.findLastIndex((ruling) => ruling.decision.action === "lift");
    return about.slice(lifted + 1).flatMap(({ decision, at, until }) =>
      decision.action === "suspend" && (until === null || until > moment(this.now())) ? [{ rule: decision.rule, at, until }] : []);
  }

  private run(accountId: string | null, input: unknown): SafetyResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = safetyRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("SAFETY_REQUEST_INVALID");
    const { command, operationKey } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const me = this.joined(accountId);
    const key = pair(accountId, operationKey);
    const first = this.answers.get(key);
    if (first) {
      if (first.command !== JSON.stringify(command)) return refuse("SAFETY_KEY_CONFLICT");
      return { ...first.result, replayed: true };
    }
    const answered = { version: 1 as const, operationKey, replayed: false };
    const result: SafetyResult = command.kind === "report" ? { ...answered, kind: "report", item: command.item, ...this.report(me, command) }
      : command.kind === "decide" ? { ...answered, kind: "decide", item: command.item, action: command.decision.action, decisionId: this.decide(me, command) }
        : { ...answered, kind: command.kind, memberId: command.memberId, outcome: this.hold(me, command) };
    this.answers.set(key, { command: JSON.stringify(command), result });
    return result;
  }

  /** Turned off, as a deleted account is. */
  private isOff(accountId: string): boolean {
    return [...this.profiles.values()].some((profile) => profile.accountId === accountId && profile.disabled);
  }

  private joined(accountId: string): FakeProfile {
    if (this.isOff(accountId)) return refuse("SETUP_ACTOR_DISABLED");
    return this.openProfile(accountId) ?? refuse("PEOPLE_NOT_JOINED");
  }

  private isNameless(profile: FakeProfile): boolean {
    return profile.closed || profile.consentWithdrawn || this.isHidden({ kind: "member_profile", id: profile.memberId });
  }

  private hold(me: FakeProfile, { kind, memberId }: Extract<SafetyCommand, { memberId: string }>): "done" | "unchanged" {
    const other = this.profiles.get(memberId) ?? refuse("SAFETY_NOT_FOUND");
    if (other.accountId === me.accountId) return refuse("SAFETY_SELF");
    const held = kind === "block" || kind === "unblock" ? this.blocks : this.mutes;
    const key = pair(me.accountId, memberId);
    if (kind === "unblock" || kind === "unmute") return held.delete(key) ? "done" : "unchanged";
    if (held.has(key)) return "unchanged";
    // The name only if the caller could open that person's page now: a mute must not read a private name.
    const opens = me.ageConfirmed && !this.isNameless(other) && other.audience !== "only_me" && !this.blocked(me.accountId, other.accountId);
    held.set(key, { memberId, name: opens ? { handle: other.handle, displayName: other.displayName } : null, at: this.stamp() });
    if (kind === "block") for (const [from, to] of [[me, other], [other, me]]) this.endFollows(from.accountId, to.accountId);
    return "done";
  }

  private report(me: FakeProfile, command: Extract<SafetyCommand, { kind: "report" }>): { reportId: string; outcome: "done" | "unchanged" } {
    if (!me.ageConfirmed) return refuse("PEOPLE_AGE_NEEDED");
    const item = this.find(command.item) ?? refuse("SAFETY_NOT_FOUND");
    const facts = this.facts(me.accountId, item);
    if (facts.own) return refuse("SAFETY_SELF");
    // A handle and a name also reach people who can't open the profile.
    if (!this.letsIn(item, me.accountId) || !canReport({ ...facts, audience: item.kind === "member_profile" ? "members" : facts.audience })) return refuse("SAFETY_NOT_FOUND");
    const all = this.reports.filter((report) => same(report.item, command.item));
    const mine = all.filter((report) => report.by === me.accountId && report.closedBy === null);
    const version = (one: { text: string; photoIds: string[] }) => JSON.stringify([one.text, one.photoIds]);
    if (mine.length >= 3 || mine.some((report) => version(report) === version(item))) return { reportId: mine[mine.length - 1].reportId, outcome: "unchanged" };
    const since = this.now() - HOUR, { moderator, suspended } = this.moderating(me), action = moderator && !suspended ? "moderate" : "report";
    if (this.reportUses.filter((use) => use.by === me.accountId && use.action === action && use.micros > since).length >= HOURLY_ALLOWANCES[action]) return refuse("SAFETY_SLOW_DOWN");
    const reportId = this.newId(), at = this.stamp();
    this.reportUses.push({ by: me.accountId, action, micros: this.last });
    this.reports.push({
      reportId, number: all.length + 1, item: command.item, by: me.accountId, reason: command.reason, note: command.note, at,
      text: item.text, photoIds: [...item.photoIds], writer: this.accountOf(item.writer), closedBy: null,
    });
    return { reportId, outcome: "done" };
  }

  private moderating({ accountId, ageConfirmed }: FakeProfile) {
    return { joined: true, ageConfirmed, moderator: this.moderators.has(accountId), suspended: this.suspensions(accountId).length > 0 };
  }

  /** The case, if this moderator may open it. Otherwise the refusal. */
  private caseFor(me: FakeProfile, ref: ReportedItem) {
    const reports = this.reports.filter((report) => same(report.item, ref));
    const item = this.find(ref);
    const writer = this.accountOf(item?.writer ?? null);
    const apart = !isShared(ref.kind) && this.blocked(me.accountId, writer);
    const refusal = reviewRefusal({
      ...this.moderating(me),
      reported: item !== null && reports.some((report) => !apart || report.by !== me.accountId),
      party: writer === me.accountId || reports.some((report) => report.writer === me.accountId) || item?.team.includes(me.accountId) === true,
    });
    if (refusal !== null || item === null) return refusal ?? "SAFETY_NOT_FOUND";
    const rulings = this.rulings.filter((ruling) => same(ruling.item, ref));
    const about = isShared(ref.kind) ? null : writer;
    const open = reports.filter((report) => report.closedBy === null);
    const running = this.suspensions(about);
    const itemState = item.deleted ? "deleted" as const : this.isHidden(ref) ? "hidden" as const : "visible" as const;
    const seen = {
      reports: reports.length, decisions: rulings.length,
      suspensions: this.rulings.filter((ruling) => about !== null && ruling.about === about && ["suspend", "lift"].includes(ruling.decision.action)).length,
    };
    const actions = availableActions({ openReports: open.length, itemState, hasPerson: about !== null && !this.isOff(about), personSuspended: running.length > 0 });
    return { ref, item, about, reports, open, rulings, running, itemState, seen, actions };
  }

  private decide(me: FakeProfile, { item: ref, decision, note, seen }: Extract<SafetyCommand, { kind: "decide" }>): string {
    const found = this.caseFor(me, ref);
    if (typeof found === "string") return refuse(found);
    const personal = decision.action === "suspend" || decision.action === "lift";
    if (seen.decisions !== found.seen.decisions || seen.reports > found.seen.reports || (personal && seen.suspensions !== found.seen.suspensions)) {
      return refuse("SAFETY_CASE_CHANGED");
    }
    if (!found.actions.includes(decision.action)) return refuse("SAFETY_ACTION_UNAVAILABLE");
    const decisionId = this.newId(), at = this.stamp();
    const until = decision.action === "suspend" && decision.days !== null ? moment(this.last + decision.days * 24 * HOUR) : null;
    this.rulings.push({ decisionId, item: ref, decision, note, at, until, by: me.memberId, about: found.about });
    if ((CLOSING_ACTIONS as readonly string[]).includes(decision.action)) {
      for (const report of found.open) if (report.number <= seen.reports) report.closedBy = decisionId;
    }
    return decisionId;
  }

  private isUnsigned(ref: ReportedItem, at: string) {
    const item = this.find(ref), writer = this.profiles.get(item?.writer ?? "");
    return isUnsigned({ kind: ref.kind, asPage: !!item?.asPage, former: !writer || (writer.closed && (writer.closedAt ?? "") <= at) });
  }

  private outcomeOf({ item, closedBy }: Report): { outcome: SafetyRead<"reports">["rows"][number]["outcome"]; decidedAt: string | null } {
    const closing = this.rulings.find((ruling) => ruling.decisionId === closedBy);
    if (!closing) return { outcome: "waiting", decidedAt: null };
    const { decision: { action }, at, until, about } = closing;
    const later = this.rulings.slice(this.rulings.indexOf(closing) + 1);
    const takenBack = action === "hide" ? later.some((ruling) => ruling.decision.action === "restore" && same(ruling.item, item))
      : action === "suspend" && later.some((ruling) => ruling.decision.action === "lift" && ruling.about === about && (until === null || ruling.at < until) && !this.isUnsigned(item, ruling.at));
    const outcome = this.isHidden(item) || (action !== "dismiss" && !takenBack) ? "acted" : takenBack ? "reversed" : "not_acted";
    return { outcome, decidedAt: at };
  }

  private nameOf(memberId: string | null) {
    const profile = memberId === null ? undefined : this.profiles.get(memberId);
    return profile && !profile.closed ? { memberId: profile.memberId, handle: profile.handle, displayName: profile.displayName } : null;
  }

  private caseRow({ ref, item, itemState, about, reports, open }: Exclude<ReturnType<FakeSafety["caseFor"]>, string>) {
    const counted = open.length > 0 ? open : reports;
    const reasons = [...new Set(counted.map((report) => report.reason))]
      .map((reason) => ({ reason, count: counted.filter((report) => report.reason === reason).length }));
    return {
      item: ref, itemState, about: about === null ? null : this.nameOf(item.writer), openReports: open.length, reasons,
      firstAt: counted[0].at, lastAt: counted[counted.length - 1].at,
    };
  }

  private read(accountId: string | null, query: SafetyQuery): SafetyRead<SafetyView> {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const me = this.joined(accountId);
    switch (query.view) {
      case "standing": {
        const endsLast = this.suspensions(accountId).sort((one, other) => (one.until ?? "~") < (other.until ?? "~") ? 1 : -1)[0];
        return { moderator: this.moderators.has(accountId), suspension: endsLast ?? null };
      }
      case "relation": {
        const key = pair(accountId, query.memberId);
        return { memberId: query.memberId, blocked: this.blocks.has(key), muted: this.mutes.has(key) };
      }
      case "blocks":
      case "mutes": {
        const held = [...this[query.view]].filter(([key]) => key.startsWith(pair(accountId, "")));
        return pageOf(held.map(([, row]) => ({ key: pair(row.at, row.memberId), row: this.isNameless(this.profiles.get(row.memberId)!) ? { ...row, name: null } : row })), query.after, "newest");
      }
      case "reports":
        return pageOf(this.reports.filter((report) => report.by === accountId).map((report) => ({ key: pair(report.at, report.reportId), row: {
          reportId: report.reportId, kind: report.item.kind, reason: report.reason, note: report.note, at: report.at, ...this.outcomeOf(report),
        } })), query.after, "newest");
      case "notices":
        return pageOf(this.rulings.flatMap(({ decisionId, item, decision, until, at, about }) => about !== accountId || decision.action === "dismiss" ? [] : [{
          key: pair(at, decisionId),
          row: { decisionId, action: decision.action, kind: item.kind, madeAt: this.find(item)?.madeAt ?? null, rule: ruleOf(decision), until, at },
        }]), query.after, "newest");
      case "desk": {
        const refs = this.reports.filter((report) => report.number === 1).map((report) => report.item);
        const refusal = reviewRefusal({ ...this.moderating(me), reported: true, party: false });
        if (refusal !== null) return refuse(refusal);
        const rows = refs.flatMap((ref) => {
          const found = this.caseFor(me, ref);
          if (typeof found === "string" || (found.open.length > 0) !== (query.state === "open")) return [];
          const row = this.caseRow(found);
          return [{ key: pair(query.state === "open" ? row.firstAt : found.rulings[found.rulings.length - 1].at, ref.id), row }];
        });
        return pageOf(rows, query.after, query.state === "open" ? "oldest" : "newest");
      }
      case "case": {
        const found = this.caseFor(me, query.item);
        if (typeof found === "string") return refuse(found);
        // In the order of the latest report of each.
        const versions = new Map<string, { at: string; text: string; photoIds: string[] }>();
        for (const { at, text, photoIds } of found.reports) {
          const version = JSON.stringify([text, photoIds]);
          versions.delete(version);
          versions.set(version, { at, text, photoIds });
        }
        return {
          ...this.caseRow(found), writtenAs: found.item.asPage, seen: found.seen, suspensions: found.running, actions: found.actions, copies: [...versions.values()].slice(-20),
          reports: pageOf(found.reports.map(({ number, reportId, reason, note, at, closedBy }) => ({
            key: String(number).padStart(10, "0"), row: { reportId, reason, note, at, open: closedBy === null },
          })), query.after, "oldest"),
          decisions: found.rulings.slice(-200).map(({ decisionId, decision, until, note, at, by }) => ({
            decisionId, action: decision.action, rule: ruleOf(decision), until, note, at, by: this.nameOf(by),
          })),
        };
      }
    }
  }
}
