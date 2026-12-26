import type { z } from "zod";

import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import {
  AGE_RULE, AUDIENCES, FIND_LIMIT, MEMBER_CONSENT, MEMBER_DATA_REGION, NEW_PROFILE_AUDIENCE, PAGE_LIMIT,
  createAccountSchema, isReservedHandle, memberCommandSchema, peopleQuerySchema,
  type Audience, type FollowList, type JoinPort, type MemberAnswer, type MemberCommand, type MemberRecords, type MyMembership,
  type MyProfile, type PeoplePort, type PeopleQuery, type PeopleRefusalCode, type PeopleResult, type Person, type PersonPage, type Relation,
} from "./port";

/**
 * People in memory: the rules of `port.ts` with no database, for screens and tests until the real adapter exists.
 * It holds invented people only, and forgets everything when the process ends.
 *
 * What it leaves out, because other parts own it: the attempt limit and a join form sent by someone who is signed in (the
 * route), suspension and rate (safety), an account that Setup turned off, and a database that is busy.
 */

type AgeRow = { ruleVersion: string; country: string; confirmedAt: string };
type ConsentRow = { version: string; agreed: boolean; recordedAt: string };
type FollowRow = { from: string; to: string; state: "requested" | "yes"; since: string };
interface Profile {
  memberId: string; handle: string; displayName: string; audience: Audience; version: number;
  closedAt: string | null; nameHidden: boolean; ages: AgeRow[]; consents: ConsentRow[];
}
interface Account {
  id: string; email: string | null; password: string; marked: boolean; restaurant: boolean; deleted: boolean;
  tenantId: string | null; profiles: Profile[]; answers: Map<string, { asked: string; answer: MemberAnswer }>;
}
type Command<K extends MemberCommand["kind"]> = Extract<MemberCommand, { kind: K }>;
type Details = Pick<Command<"join">, "handle" | "displayName" | "age" | "consent">;

/** What a test or a screen needs around the port. The live tests build the same one on the local database. */
export interface PeopleWorld {
  /** An account that exists already. `marked`: joining made it and did not finish. `restaurant`: it can open one. */
  addAccount(account?: { email?: string; password?: string; marked?: boolean; restaurant?: boolean }): Promise<string>;
  /** The account that signs in with these, or null. */
  signIn(email: string, password: string): Promise<string | null>;
  /**
   * The port for one signed-in account. With null it is a visitor who passed the age screen: only `person` answers. For an
   * account that has not joined, `person` answers PEOPLE_NOT_JOINED: the route then asks as for a visitor.
   */
  reader(accountId: string | null): PeoplePort;
  /** The signed-out half. */
  door(): JoinPort;
  /** As if the rule or the terms had changed since this person's latest answer: adds a row with an old version. */
  outdate(accountId: string, what: "age" | "consent"): Promise<void>;
  /** What the safety lane does to people. A block ends follows and requests both ways. */
  block(byAccount: string, ofAccount: string): Promise<void>;
  unblock(byAccount: string, ofAccount: string): Promise<void>;
  hideName(accountId: string): Promise<void>;
}

/** The time and the member id of the last person on a page. */
const CURSOR = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z [0-9a-f-]{36}$/;

class Refused extends Error {
  constructor(readonly code: PeopleRefusalCode) { super(code); }
}
function refuse(code: PeopleRefusalCode): never { throw new Refused(code); }

/** Runs without a pause, so two calls never mix. Copies the answer, so a caller can't change what is stored. */
async function settle<T>(work: () => T): Promise<PeopleResult<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code };
    throw error;
  }
}

/** Why these joining details can't be taken, in the order the port names. A handle that is taken comes later. */
function problemWith({ age, consent, handle }: Details) {
  if (age.ruleVersion !== AGE_RULE.version || consent.version !== MEMBER_CONSENT.version) return "PEOPLE_RULES_CHANGED";
  if (!age.oldEnough) return "PEOPLE_AGE_NEEDED";
  if (!consent.agreed) return "PEOPLE_CONSENT_NEEDED";
  return isReservedHandle(handle) ? "PEOPLE_HANDLE_RESERVED" : null;
}

const openProfile = (account: Account) => account.profiles.find((profile) => profile.closedAt === null);
const mine = (profile: Profile): MyProfile => ({
  memberId: profile.memberId, handle: profile.handle, displayName: profile.displayName, audience: profile.audience, profileVersion: profile.version,
});
const ageConfirmed = (profile: Profile) => profile.ages.at(-1)?.ruleVersion === AGE_RULE.version;
function consentOf(profile: Profile): "given" | "outdated" | "withdrawn" {
  const latest = profile.consents.at(-1);
  if (!latest?.agreed) return "withdrawn";
  return latest.version === MEMBER_CONSENT.version ? "given" : "outdated";
}
/** Nobody else is told this name: consent withdrawn, or hidden by a moderator. */
const nameless = (profile: Profile) => profile.nameHidden || consentOf(profile) === "withdrawn";
const named = ({ memberId, handle, displayName }: Profile) => ({ state: "member" as const, memberId, handle, displayName });
const personOf = (profile: Profile): Person => nameless(profile) ? { state: "hidden", memberId: profile.memberId } : named(profile);

function joined(account: Account): Profile {
  return openProfile(account) ?? refuse("PEOPLE_NOT_JOINED");
}
/** What `assert_can_act` asks of a joined person before its own checks. */
function assertReady(profile: Profile): void {
  if (!ageConfirmed(profile)) refuse("PEOPLE_AGE_NEEDED");
  if (consentOf(profile) !== "given") refuse("PEOPLE_CONSENT_NEEDED");
}

export function createPeopleWorld(): PeopleWorld {
  const accounts = new Map<string, Account>();
  const blocks = new Set<string>();
  let follows: FollowRow[] = [];
  let lastMoment = 0;

  /** UTC with six decimals, and later than every one before it, so "newest first" is never a tie. */
  function moment(): string {
    lastMoment = Math.max(Date.now() * 1000, lastMoment + 1);
    return new Date(Math.floor(lastMoment / 1000)).toISOString().replace("Z", `${String(lastMoment % 1000).padStart(3, "0")}Z`);
  }

  const byEmail = (email: string) => [...accounts.values()].find((account) => account.email === email);
  const everyProfile = () => [...accounts.values()].flatMap((account) => account.profiles.map((profile) => ({ account, profile })));

  function accountOf(accountId: string | null): Account {
    const account = accountId === null ? undefined : accounts.get(accountId);
    return account && !account.deleted ? account : refuse("SETUP_AUTH_REQUIRED");
  }
  function insertAccount(from: Pick<Account, "email" | "password" | "marked" | "restaurant">): Account {
    const account: Account = { ...from, id: crypto.randomUUID(), deleted: false, tenantId: null, profiles: [], answers: new Map() };
    accounts.set(account.id, account);
    return account;
  }

  const followRow = (from: string, to: string) => follows.find((row) => row.from === from && row.to === to);
  const relation = (me: string, them: string): Relation => ({ iFollow: followRow(me, them)?.state ?? "no", followsMe: followRow(them, me)?.state ?? "no" });
  function dropFollow(from: string, to: string): void {
    follows = follows.filter((row) => row.from !== from || row.to !== to);
  }
  /** `since` starts again with a "yes", and not when the same thing is asked twice. */
  function setFollow(from: string, to: string, state: FollowRow["state"]): void {
    if (followRow(from, to)?.state === state) return;
    dropFollow(from, to);
    follows.push({ from, to, state, since: moment() });
  }

  /** Whether anyone else may be told that this profile exists. The caller still looks at "followers" and "members". */
  function findable(account: Account | null, { account: owner, profile }: { account: Account; profile: Profile }): boolean {
    return profile.closedAt === null && !nameless(profile) && profile.audience !== "only_me"
      && !(account && (blocks.has(`${account.id} ${owner.id}`) || blocks.has(`${owner.id} ${account.id}`)));
  }
  function someone(account: Account | null, memberId: string): Profile {
    const found = everyProfile().find(({ profile }) => profile.memberId === memberId);
    return found && findable(account, found) ? found.profile : refuse("PEOPLE_NOT_FOUND");
  }

  function join(account: Account, details: Details): MemberAnswer {
    const already = openProfile(account);
    const problem = already ? null : problemWith(details);
    if (problem) refuse(problem);
    if (!already && everyProfile().some(({ profile }) => profile.handle === details.handle)) refuse("PEOPLE_HANDLE_TAKEN");
    account.tenantId ??= crypto.randomUUID();
    const now = moment();
    const profile = already ?? {
      memberId: crypto.randomUUID(), handle: details.handle, displayName: details.displayName, audience: NEW_PROFILE_AUDIENCE,
      version: Math.max(0, ...account.profiles.map((old) => old.version)) + 1,
      closedAt: null, nameHidden: false,
      ages: [{ ruleVersion: details.age.ruleVersion, country: details.age.country, confirmedAt: now }],
      consents: [{ version: details.consent.version, agreed: true, recordedAt: now }],
    };
    if (!already) account.profiles.push(profile);
    return { version: 1, kind: "join", replayed: false, outcome: already ? "already_joined" : "joined", tenantId: account.tenantId, profile: mine(profile) };
  }

  function confirmAge(profile: Profile, { age }: Command<"confirm_age">): MemberAnswer {
    if (age.ruleVersion !== AGE_RULE.version) refuse("PEOPLE_RULES_CHANGED");
    if (!age.oldEnough) refuse("PEOPLE_AGE_NEEDED");
    const row = { ruleVersion: age.ruleVersion, country: age.country, confirmedAt: moment() };
    profile.ages.push(row);
    return { version: 1, kind: "confirm_age", replayed: false, ...row };
  }

  function saveProfile(profile: Profile, { expectedVersion, displayName, audience }: Command<"save_profile">): MemberAnswer {
    if (expectedVersion !== profile.version) refuse("PEOPLE_PROFILE_STALE");
    const sameName = displayName === profile.displayName;
    if (!sameName || AUDIENCES.indexOf(audience) < AUDIENCES.indexOf(profile.audience)) assertReady(profile);
    const unchanged = sameName && audience === profile.audience;
    if (!unchanged) Object.assign(profile, { displayName, audience, version: profile.version + 1 });
    return { version: 1, kind: "save_profile", replayed: false, outcome: unchanged ? "unchanged" : "saved", profile: mine(profile) };
  }

  function setConsent(profile: Profile, { consent: { agreed, version } }: Command<"set_consent">): MemberAnswer {
    if (agreed && version !== MEMBER_CONSENT.version) refuse("PEOPLE_RULES_CHANGED");
    const unchanged = consentOf(profile) === (agreed ? "given" : "withdrawn");
    // A withdrawal takes back the terms last agreed to, whatever version the page named.
    const consent = { agreed, version: agreed ? version : profile.consents.findLast((row) => row.agreed)?.version ?? version };
    if (!unchanged) profile.consents.push({ ...consent, recordedAt: moment() });
    return { version: 1, kind: "set_consent", replayed: false, outcome: unchanged ? "unchanged" : "saved", consent };
  }

  function deleteAccount(account: Account): MemberAnswer {
    const profile = openProfile(account);
    if (!profile && !account.marked) refuse("PEOPLE_NOT_JOINED");
    if (profile) {
      Object.assign(profile, { closedAt: moment(), displayName: "", version: profile.version + 1 });
      follows = follows.filter((row) => row.from !== profile.memberId && row.to !== profile.memberId);
    }
    account.answers.clear();
    const goes = account.marked && !account.restaurant;
    if (goes) Object.assign(account, { deleted: true, email: null, password: "" });
    return { version: 1, kind: "delete_account", replayed: false, outcome: goes ? "account_deleted" : "membership_closed" };
  }

  function follow(account: Account, me: Profile, memberId: string): void {
    assertReady(me);
    if (memberId === me.memberId) refuse("PEOPLE_SELF");
    const { audience } = someone(account, memberId);
    if (followRow(me.memberId, memberId)?.state !== "yes") setFollow(me.memberId, memberId, audience === "followers" ? "requested" : "yes");
  }
  function answerFollow(me: Profile, memberId: string, accept: boolean): void {
    if (accept) assertReady(me);
    if (followRow(memberId, me.memberId)?.state !== "requested") refuse("PEOPLE_REQUEST_GONE");
    if (accept) setFollow(memberId, me.memberId, "yes");
    else dropFollow(memberId, me.memberId);
  }

  function act(account: Account, command: MemberCommand): MemberAnswer {
    if (command.kind === "join") return join(account, command);
    if (command.kind === "delete_account") return deleteAccount(account);
    const me = joined(account);
    switch (command.kind) {
      case "confirm_age": return confirmAge(me, command);
      case "save_profile": return saveProfile(me, command);
      case "set_consent": return setConsent(me, command);
      case "follow": follow(account, me, command.memberId); break;
      case "unfollow": dropFollow(me.memberId, command.memberId); break;
      case "answer_follow": answerFollow(me, command.memberId, command.accept); break;
      case "remove_follower": dropFollow(command.memberId, me.memberId); break;
    }
    return { version: 1, kind: command.kind, replayed: false, memberId: command.memberId, relation: relation(me.memberId, command.memberId) };
  }

  function run(accountId: string | null, sent: MemberCommand): MemberAnswer {
    const account = accountOf(accountId);
    const { data: command } = memberCommandSchema.safeParse(sent);
    if (!command) return refuse("PEOPLE_REQUEST_INVALID");
    if (command.accountId !== account.id) refuse(ACCOUNT_CHANGED);
    if (command.kind === "delete_account" && command.currentPassword !== account.password) refuse("PEOPLE_PASSWORD_WRONG");
    // The password is checked and never kept, so it is no part of what the key stands for.
    const asked = JSON.stringify({ ...command, currentPassword: undefined });
    const earlier = account.answers.get(command.operationKey);
    if (earlier) return earlier.asked === asked ? { ...earlier.answer, replayed: true } : refuse("PEOPLE_KEY_CONFLICT");
    const answer = act(account, command);
    account.answers.set(command.operationKey, { asked, answer });
    return answer;
  }

  function membership(account: Account): MyMembership {
    const profile = openProfile(account);
    const who = { version: 1 as const, view: "me" as const, accountId: account.id, marked: account.marked };
    if (!profile || account.tenantId === null) return { ...who, state: "not_joined" };
    return { ...who, state: "joined", tenantId: account.tenantId, profile: mine(profile), ageConfirmed: ageConfirmed(profile), consent: consentOf(profile) };
  }

  function personPage(accountId: string | null, memberId: string): PersonPage {
    const page = { version: 1 as const, view: "person" as const };
    if (accountId === null) {
      const profile = someone(null, memberId);
      if (profile.audience !== "everyone") refuse("PEOPLE_NOT_FOUND");
      return { ...page, detail: "full", person: named(profile), isMe: false, relation: null };
    }
    const account = accountOf(accountId);
    const me = joined(account);
    if (memberId === me.memberId) return { ...page, detail: "full", person: named(me), isMe: true, relation: null };
    if (!ageConfirmed(me)) refuse("PEOPLE_AGE_NEEDED");
    const profile = someone(account, memberId);
    const between = relation(me.memberId, memberId);
    const full = profile.audience !== "followers" || between.iFollow === "yes";
    return { ...page, detail: full ? "full" : "name_only", person: named(profile), isMe: false, relation: between };
  }

  function find(account: Account, text: string) {
    if (!ageConfirmed(joined(account))) refuse("PEOPLE_AGE_NEEDED");
    const people = everyProfile().filter((entry) => findable(account, entry)).map(({ profile }) => profile)
      .filter(({ handle, audience }) => handle === text || (handle.startsWith(text) && audience !== "followers"))
      .sort((a, b) => (a.handle < b.handle ? -1 : 1)).slice(0, FIND_LIMIT).map(named);
    return { version: 1 as const, view: "find" as const, people };
  }

  function followList(account: Account, view: FollowList["view"], cursor?: string): FollowList {
    const { memberId: me } = joined(account);
    if (cursor !== undefined && !CURSOR.test(cursor)) refuse("PEOPLE_REQUEST_INVALID");
    const [time, id] = cursor?.split(" ") ?? [];
    const profiles = new Map(everyProfile().map(({ profile }) => [profile.memberId, profile]));
    const rows = follows
      .filter((row) => (view === "following" ? row.from : row.to) === me && row.state === (view === "requests" ? "requested" : "yes"))
      .map((row) => ({ id: view === "following" ? row.to : row.from, since: row.since }))
      .sort((a, b) => (a.since === b.since ? (a.id < b.id ? -1 : 1) : (a.since > b.since ? -1 : 1)))
      .filter((row) => !time || !id || row.since < time || (row.since === time && row.id > id));
    const page = rows.slice(0, PAGE_LIMIT);
    const last = rows.length > PAGE_LIMIT ? page.at(-1) : undefined;
    return {
      version: 1, view, accountId: account.id, nextCursor: last ? `${last.since} ${last.id}` : null,
      people: page.flatMap((row) => {
        const profile = profiles.get(row.id);
        return profile ? [{ person: personOf(profile), since: row.since }] : [];
      }),
    };
  }

  function records(account: Account): MemberRecords {
    return {
      version: 1, view: "records", readAt: moment(), membership: membership(account),
      closedProfiles: account.profiles.flatMap(({ memberId, handle, closedAt }) => (closedAt === null ? [] : [{ memberId, handle, closedAt }])),
      ageConfirmations: account.profiles.flatMap(({ ages }) => ages.map((row) => ({ ...row, dataRegion: MEMBER_DATA_REGION }))),
      consents: account.profiles.flatMap(({ consents }) => consents.map((row) => ({ purpose: MEMBER_CONSENT.purpose, ...row, dataRegion: MEMBER_DATA_REGION }))),
    };
  }

  function read(accountId: string | null, sent: PeopleQuery) {
    const { data: query } = peopleQuerySchema.safeParse(sent);
    if (!query) return refuse("PEOPLE_REQUEST_INVALID");
    if (query.view === "person") return personPage(accountId, query.id);
    const account = accountOf(accountId);
    switch (query.view) {
      case "me": return membership(account);
      case "find": return find(account, query.handle);
      case "records": return records(account);
      default: return followList(account, query.view, query.cursor);
    }
  }

  async function createAccount(sent: z.infer<typeof createAccountSchema>): ReturnType<JoinPort["createAccount"]> {
    const { data: request } = createAccountSchema.safeParse(sent);
    if (!request) return { ok: false, code: "PEOPLE_REQUEST_INVALID" };
    const problem = problemWith(request);
    if (problem) return { ok: false, code: problem };
    if (!byEmail(request.email)) {
      const account = insertAccount({ email: request.email, password: request.password, marked: true, restaurant: false });
      // A handle that is taken leaves the account made and not joined. The answer does not say so.
      await settle(() => join(account, request));
    }
    return { ok: true, value: { version: 1, kind: "create_account", next: "sign_in" } };
  }

  return {
    async addAccount({ email, password = "an invented password", marked = false, restaurant = false } = {}) {
      return insertAccount({ email: email?.toLowerCase() ?? null, password, marked, restaurant }).id;
    },
    async signIn(email, password) {
      const account = byEmail(email.trim().toLowerCase());
      return account && account.password === password ? account.id : null;
    },
    reader: (accountId) => ({
      run: ((command: MemberCommand) => settle(() => run(accountId, command))) as PeoplePort["run"],
      read: ((query: PeopleQuery) => settle(() => read(accountId, query))) as PeoplePort["read"],
    }),
    door: () => ({ createAccount }),
    async outdate(accountId, what) {
      const profile = joined(accountOf(accountId));
      const [age, consent] = [profile.ages.at(-1), profile.consents.at(-1)];
      if (what === "age" && age) profile.ages.push({ ...age, ruleVersion: "age-0", confirmedAt: moment() });
      if (what === "consent" && consent) profile.consents.push({ ...consent, version: "membership-test-0", recordedAt: moment() });
    },
    async block(byAccount, ofAccount) {
      blocks.add(`${byAccount} ${ofAccount}`);
      const [a, b] = [byAccount, ofAccount].map((id) => openProfile(accountOf(id))?.memberId);
      if (a && b) { dropFollow(a, b); dropFollow(b, a); }
    },
    async unblock(byAccount, ofAccount) { blocks.delete(`${byAccount} ${ofAccount}`); },
    async hideName(accountId) { joined(accountOf(accountId)).nameHidden = true; },
  };
}
