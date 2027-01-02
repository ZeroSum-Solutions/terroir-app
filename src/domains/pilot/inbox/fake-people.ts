import type { Audience, Person } from "@/domains/pilot/people/port";
import { actRefusal } from "@/domains/pilot/safety/port";

import { HOUR, pair, put, refuse } from "./fake-tools";
import type { InboxWorld, Joined, Standing } from "./fake-world";
import { INBOX_HOURLY_ALLOWANCES, isInboxRefusal, type InboxResult } from "./port";

/** What stands between a reader and somebody else. */
type Apart = { blockedSince: string | null; muted: boolean };
/** `closed`: since when consent was withdrawn then, if it was, and who stood apart. What people do after that doesn't change it. */
export type Profile = {
  memberId: string; accountId: string; handle: string; displayName: string; audience: Audience; closed: { withdrawnSince: string | null; apart: Map<string, Apart> } | null;
};
type Account = Standing & { accountId: string; withdrawnSince: string | null; answers: Map<string, { asked: string; result: InboxResult }>; uses: { action: string; micros: number }[] };
type PeopleWorld = Pick<InboxWorld, "addAccount" | "join" | "set" | "setAudience" | "follow" | "block" | "mute" | "switchOn" | "later">;

/** The people of `./fake`: what other lanes know of them, and the time. */
export function createPeople(clock: () => number) {
  let [ahead, last] = [0, 0];
  const switchedOn = { message: true, producer_page: true };
  const now = () => clock() + ahead;
  const accounts = new Map<string, Account>();
  const profiles = new Map<string, Profile>();
  const [follows, mutes] = [new Set<string>(), new Set<string>()];
  const blocks = new Map<string, /* since when */ string>();

  /** UTC with six decimals, and later than every one before it. */
  function moment(): string {
    last = Math.max(now() * 1000, last + 1);
    return new Date(Math.floor(last / 1000)).toISOString().replace("Z", `${String(last % 1000).padStart(3, "0")}Z`);
  }
  const profileOf = (memberId: string) => profiles.get(memberId) ?? refuse("INBOX_NOT_FOUND");
  const accountOf = (profile: Profile) => accounts.get(profile.accountId) ?? refuse("SETUP_AUTH_REQUIRED");
  const openOf = (accountId: string) => [...profiles.values()].find((profile) => profile.accountId === accountId && profile.closed === null);
  const joined = (accountId: string) => openOf(accountId) ?? refuse("PEOPLE_NOT_JOINED");
  const withdrawnSince = (profile: Profile) => (profile.closed ?? accountOf(profile)).withdrawnSince;
  const withdrawn = (profile: Profile) => withdrawnSince(profile) !== null;
  /** This member id is not joined: for good, or while the account is turned off. */
  const gone = (profile: Profile) => profile.closed !== null || accountOf(profile).turnedOff;
  /** The open profiles of two people, both ways round. A block counts by person, also one on an id they had before. */
  function bothWays(one: Joined, other: Joined): [Profile, Profile][] {
    const [a, b] = [openOf(one.accountId), openOf(other.accountId)];
    return a && b ? [[a, b], [b, a]] : [];
  }
  function apartNow(reader: string, other: string): Apart {
    const since = [pair(reader, other), pair(other, reader)].flatMap((key) => blocks.get(key) ?? []).sort();
    return { blockedSince: since[0] ?? null, muted: mutes.has(pair(reader, other)) };
  }
  function nameOf(profile: Profile): Person {
    if (gone(profile)) return { state: "former" };
    const { memberId, handle, displayName } = profile;
    return accountOf(profile).nameHidden || withdrawn(profile) ? { state: "hidden", memberId } : { state: "member", memberId, handle, displayName };
  }

  /** `assert_standing`: who the person is, and nothing about anybody else. */
  function assertStanding(me: Profile): void {
    const { ageConfirmed, consent, suspended } = accountOf(me);
    const refusal = actRefusal({ signedIn: true, joined: true, ageConfirmed, consented: consent === "given", suspended, switchedOn: true, underAllowance: true });
    if (refusal !== null) refuse(isInboxRefusal(refusal) ? refusal : "INBOX_REQUEST_INVALID");
  }
  /** `assert_can_act`. The answer records the use, once nothing else can refuse. */
  function assertCanAct(me: Profile, action: keyof typeof INBOX_HOURLY_ALLOWANCES): () => void {
    const account = accountOf(me);
    const micros = Math.max(now() * 1000, last);
    account.uses = account.uses.filter((use) => use.micros > micros - HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: true, ageConfirmed: account.ageConfirmed, consented: account.consent === "given", suspended: account.suspended,
      switchedOn: switchedOn.message || action === "accept_chat", underAllowance: account.uses.filter((use) => use.action === action).length < INBOX_HOURLY_ALLOWANCES[action],
    });
    if (refusal !== null) return isInboxRefusal(refusal) ? refuse(refusal) : refuse("INBOX_REQUEST_INVALID");
    return () => { account.uses = [...account.uses, { action, micros }]; };
  }

  async function addAccount(accountId: string = crypto.randomUUID()): Promise<string> {
    accounts.set(accountId, { accountId, ageConfirmed: true, consent: "given", suspended: false, nameHidden: false, turnedOff: false, withdrawnSince: null, answers: new Map(), uses: [] });
    return accountId;
  }
  const world: PeopleWorld = {
    addAccount,
    async join({ accountId = crypto.randomUUID(), handle, displayName, audience = "members" } = {}) {
      if (!accounts.has(accountId)) await addAccount(accountId);
      // Joining asks for both. A moderator had hidden the name of the profile before.
      Object.assign(accounts.get(accountId) ?? {}, { ageConfirmed: true, consent: "given", withdrawnSince: null, nameHidden: false });
      const memberId = crypto.randomUUID();
      const name = handle ?? `m_${memberId.slice(0, 8)}`;
      profiles.set(memberId, { memberId, accountId, handle: name, displayName: displayName ?? `Name of ${name}`, audience, closed: null });
      return { accountId, memberId };
    },
    async set(accountId, change) {
      const account = accounts.get(accountId) ?? refuse("SETUP_AUTH_REQUIRED");
      Object.assign(account, change);
      account.withdrawnSince = account.consent === "withdrawn" ? account.withdrawnSince ?? moment() : null;
    },
    async setAudience({ memberId }, audience) { profileOf(memberId).audience = audience; },
    async follow(from, to, yes = true) { put(follows, pair(from.memberId, to.memberId), yes === true); },
    async block(by, of, yes = true) {
      const key = pair(by.accountId, of.accountId);
      if (!yes) blocks.delete(key);
      else {
        blocks.set(key, blocks.get(key) ?? moment());
        for (const [from, to] of bothWays(by, of)) follows.delete(pair(from.memberId, to.memberId));
      }
    },
    async mute(by, of, yes = true) { put(mutes, pair(by.accountId, of.accountId), yes); },
    async switchOn(on, kind = "message") { switchedOn[kind] = on; },
    async later(hours) { ahead += hours * 3_600_000; },
  };
  return {
    world, now, moment, profileOf, accountOf, joined, bothWays, withdrawn, withdrawnSince, gone, nameOf, assertStanding, assertCanAct,
    account: (accountId: string | null) => accounts.get(accountId ?? "") ?? refuse("SETUP_AUTH_REQUIRED"),
    isOn: (kind: keyof typeof switchedOn) => switchedOn[kind],
    follows: (from: Profile, to: Profile) => follows.has(pair(from.memberId, to.memberId)),
    canOpen: (profile: Profile) => profile.audience !== "only_me" && nameOf(profile).state === "member",
    /** In a chat of two. A profile that has closed is never blocked. */
    blocked: (one: Profile, other: Profile) => one.closed === null && other.closed === null && apartNow(one.accountId, other.accountId).blockedSince !== null,
    muted: (by: Profile, of: Profile) => mutes.has(pair(by.accountId, of.accountId)),
    /** In a room and in a chat with a page, where what stood when a profile closed stays. */
    apart: (reader: Profile, writer: Profile): Apart => (writer.closed ? writer.closed.apart.get(reader.accountId) ?? { blockedSince: null, muted: false } : apartNow(reader.accountId, writer.accountId)),
    close(profile: Profile): void {
      profile.closed = { withdrawnSince: withdrawnSince(profile), apart: new Map([...accounts.keys()].map((reader) => [reader, apartNow(reader, profile.accountId)])) };
      for (const key of follows) if (key.includes(profile.memberId)) follows.delete(key);
      accountOf(profile).answers.clear();
    },
  };
}
export type People = ReturnType<typeof createPeople>;
