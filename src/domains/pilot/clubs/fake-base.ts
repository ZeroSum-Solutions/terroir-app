import { MEDIA_MAX_PER_ITEM, type AttachedPhotos, type ShownPhotos } from "@/domains/pilot/media/port";
import type { Audience, Person } from "@/domains/pilot/people/port";
import { actRefusal } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  CLUBS_HOURLY_ALLOWANCES, type ClubAccess, type ClubPlace, type ClubsAnswer, type ClubsRefusalCode, type ClubsRequest, type ClubsResult, type Standing,
} from "./port";

/** What `fake.ts` stands on: the shapes it keeps, and what it needs from other lanes: people, blocks, photos, allowances and answers to repeated requests. */

export type FakeMember = {
  accountId: string; memberId: string; handle: string; displayName: string; audience: Audience; ageConfirmed: boolean;
  consent: "given" | "outdated" | "withdrawn"; suspended: boolean; disabled: boolean; closed: boolean;
};

class Refused extends Error {
  constructor(readonly code: ClubsRefusalCode) { super(code); }
}
export const refuse = (code: ClubsRefusalCode): never => { throw new Refused(code); };
/** Runs without a pause, so two calls never mix. A copy, so that nothing a caller does to an answer changes what is held here. */
export async function answer<T>(work: () => T): Promise<ClubsAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

const PAGE = 50;
const HOUR = 3_600_000_000;
export const DAY = 24 * HOUR;
const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;
const MARK = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z [0-9a-f-]{36}$/;

/** Rows in the order of their keys, a time and an id. `after` is the last key the caller has seen. */
export function pageOf<T>(rows: { at: string; id: string; row: T }[], after: string | undefined, order: "oldest" | "newest"): { rows: T[]; next: string | null } {
  if (after !== undefined && !MARK.test(after)) return refuse("CLUBS_REQUEST_INVALID");
  const sign = order === "oldest" ? 1 : -1;
  const compare = (one: string, other: string) => (one === other ? 0 : one < other ? -sign : sign);
  const rest = rows.map(({ at, id, row }) => ({ key: `${at} ${id}`, row }))
    .filter(({ key }) => after === undefined || compare(key, after) > 0).sort((one, other) => compare(one.key, other.key));
  return { rows: rest.slice(0, PAGE).map(({ row }) => row), next: rest.length > PAGE ? rest[PAGE - 1].key : null };
}

/** `memberId` is the id the person had when the row was made. */
export type Row = Omit<Standing, "place"> & { accountId: string; memberId: string; place: Exclude<ClubPlace, "none">; since: string; /** When they last said no to an offer of the role. */ saidNo: number | null };
/** Somebody on a list, a row or a removal. */
export type Listed = Standing & { accountId: string; memberId: string; since: string };
export type Club = {
  clubId: string; name: string; about: string | null; area: string | null; access: ClubAccess; photos: ShownPhotos;
  version: number; closed: boolean; hidden: boolean; startedAt: string; privateSince: string | null; rows: Row[];
  /** By account: under which member id an organiser put this person out or turned them down. Only their own yes to an invite ends it. `late`: their place had already ended. */
  removals: Map<string, { memberId: string; since: string; late: boolean }>;
  /** The places that ended, oldest first. `own`: the person ended it. `shutOut`: somebody else did, while it counted. */
  endings: { accountId: string; memberId: string; place: Row["place"]; at: number; own: boolean; shutOut: boolean }[];
};

export class FakeBase {
  /** By member id. A person who closes a profile and joins Terroir again has two, with one account. */
  readonly members = new Map<string, FakeMember>();
  /** Stored photos by id, with the account that uploaded each. */
  readonly photos = new Map<string, { accountId: string; width: number; height: number }>();
  /** The switch `club`. */
  switchedOn = true;
  protected readonly blocks = new Set<string>();
  private readonly uses: { accountId: string; action: string; micros: number }[] = [];
  private readonly answers = new Map<string, { command: string; result: ClubsResult }>();
  private last = 0;

  constructor(private readonly clock: () => number = Date.now, protected readonly newId: () => string = () => crypto.randomUUID()) {}

  join(person: Pick<FakeMember, "accountId" | "memberId" | "handle" | "displayName"> & Partial<FakeMember>): FakeMember {
    const member = { audience: "followers" as const, ageConfirmed: true, consent: "given" as const, suspended: false, disabled: false, closed: false, ...person };
    this.members.set(member.memberId, member);
    return member;
  }

  /** Always later than the last one. */
  protected stamp(): string {
    this.last = Math.max(this.clock() * 1000, this.last + 1);
    return moment(this.last);
  }
  protected now(): number { return Math.max(this.clock() * 1000, this.last); }

  protected openProfile(accountId: string): FakeMember | null {
    return [...this.members.values()].find((member) => member.accountId === accountId && !member.closed) ?? null;
  }
  /** The account is turned off. */
  protected isOff(accountId: string): boolean {
    return [...this.members.values()].some((member) => member.accountId === accountId && member.disabled);
  }
  protected blocked(one: string, other: string): boolean {
    return this.blocks.has(`${one} ${other}`) || this.blocks.has(`${other} ${one}`);
  }
  protected joined(accountId: string): FakeMember {
    return this.isOff(accountId) ? refuse("SETUP_ACTOR_DISABLED") : this.openProfile(accountId) ?? refuse("PEOPLE_NOT_JOINED");
  }
  protected personOf(memberId: string): Person {
    const member = this.members.get(memberId);
    if (!member || member.closed) return { state: "former" };
    return member.consent === "withdrawn" ? { state: "hidden", memberId } : { state: "member", memberId, handle: member.handle, displayName: member.displayName };
  }

  /** A replay, or `work` once. `action` is the allowance of a command that adds something. A refused command uses nothing. */
  protected once(accountId: string, request: ClubsRequest, action: keyof typeof CLUBS_HOURLY_ALLOWANCES | null, work: (me: FakeMember) => object): ClubsResult {
    if (request.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const me = this.joined(accountId), { operationKey } = request;
    const key = `${accountId} ${operationKey}`, command = JSON.stringify(request.command), first = this.answers.get(key);
    if (first) return first.command === command ? { ...first.result, replayed: true } : refuse("CLUBS_KEY_CONFLICT");
    if (action) this.assertCanAct(me, action);
    const result = { version: 1, operationKey, replayed: false, ...work(me) } as ClubsResult;
    if (action) this.uses.push({ accountId, action, micros: this.now() });
    this.answers.set(key, { command, result });
    return result;
  }

  private assertCanAct(me: FakeMember, action: keyof typeof CLUBS_HOURLY_ALLOWANCES): void {
    const recent = this.uses.filter((use) => use.accountId === me.accountId && use.action === action && use.micros > this.now() - HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: true, ageConfirmed: me.ageConfirmed, consented: me.consent === "given", suspended: me.suspended,
      switchedOn: this.switchedOn, underAllowance: recent.length < CLUBS_HOURLY_ALLOWANCES[action],
    });
    if (refusal) refuse(refusal as ClubsRefusalCode);
  }

  /** The part of `attach_media` that a screen needs. Photos that the person never saw stay. */
  protected attach(me: FakeMember, before: ShownPhotos, { photos, shown }: AttachedPhotos): ShownPhotos {
    const listed = photos.map(({ mediaId, description }) => {
      const photo = this.photos.get(mediaId);
      if (!photo || (photo.accountId !== me.accountId && !before.some((one) => one.mediaId === mediaId))) return refuse("MEDIA_NOT_FOUND");
      return { mediaId, description, width: photo.width, height: photo.height };
    });
    const unseen = before.filter(({ mediaId }) => !shown.includes(mediaId) && !photos.some((photo) => photo.mediaId === mediaId));
    return listed.length + unseen.length > MEDIA_MAX_PER_ITEM ? refuse("MEDIA_ITEM_FULL") : [...listed, ...unseen];
  }
}
