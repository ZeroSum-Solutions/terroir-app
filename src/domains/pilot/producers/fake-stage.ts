import { beforeEach, expect } from "vitest";

import type { ProducersWorld } from "./fake";
import {
  matchesProducerResult, PRODUCER_VIEWS, producerResultSchema,
  type ProducerAnswer, type ProducerCommand, type ProducerQuery, type ProducerRefusalCode, type ProducerRequest, type ProducerRole, type ProducersPort,
} from "./port";

export const nobody = "00000000-0000-4000-8000-000000000000";
/** A command as a test writes it. The ids that its screen would hold can be left out: then it has what the person is shown just now. */
type Loose<C> = C extends ProducerCommand ? Omit<C, "inviteId" | "placeId"> & Partial<Pick<C, Extract<keyof C, "inviteId" | "placeId">>> : never;
type LooseClaim<C> = C extends { kind: "withdraw_claim" } ? Omit<C, "claimId"> & { claimId?: string } : C;
export type Said = LooseClaim<Loose<ProducerCommand>>;
type Who = { accountId: string | null; memberId: string };

/** From every page of a list, or nothing when the list is refused. */
async function found<Row>(read: (after?: string) => Promise<ProducerAnswer<{ rows: Row[]; next: string | null }>>, fits: (row: Row) => boolean): Promise<Row | undefined> {
  for (let after: string | undefined; ;) {
    const answer = await read(after);
    const row = answer.ok ? answer.value.rows.find(fits) : undefined;
    if (row || !answer.ok || answer.value.next === null) return row;
    after = answer.value.next;
  }
}
/** The whole command, with the ids that this person's screens show at this moment. What they can't see is `nobody`. */
export async function asShown(port: ProducersPort, said: Said): Promise<ProducerCommand> {
  const fill = async (): Promise<object> => {
    switch (said.kind) {
      case "withdraw_claim": {
        const claim = await found((after) => port.read({ view: "my_claims", after }), (row) => row.page.pageId === said.pageId && row.state === "waiting");
        return { claimId: claim?.claimId ?? nobody };
      }
      case "answer_invite": {
        const invite = await found((after) => port.read({ view: "my_invites", after }), (row) => row.page.pageId === said.pageId);
        return { inviteId: invite?.inviteId ?? nobody };
      }
      case "leave": case "save_page": {
        const mine = await port.read({ view: "mine" });
        return { placeId: (mine.ok && mine.value.teams.find((team) => team.pageId === said.pageId)?.placeId) || nobody };
      }
      case "set_role": case "remove_member": case "withdraw_invite": {
        const team = await port.read({ view: "team", id: said.pageId });
        const their = <T extends { memberId: string }>(rows: T[]) => rows.find((row) => row.memberId === said.memberId);
        return said.kind === "withdraw_invite" ? { inviteId: (team.ok && their(team.value.invites)?.inviteId) || nobody }
          : { placeId: (team.ok && their(team.value.members)?.placeId) || nobody };
      }
      default: return {};
    }
  };
  return { ...await fill(), ...said } as ProducerCommand;
}

/** One account's hands on the port. Every answer must fit its schema and prove its request. A refusal is thrown as its code. */
export function hands(world: ProducersWorld, { accountId, memberId }: Who) {
  const port = world.as(accountId);
  return {
    accountId: accountId ?? nobody, memberId, shown: (said: Said) => asShown(port, said),
    async run(said: Said, operationKey: string = crypto.randomUUID()) {
      const command = await asShown(port, said);
      const request: ProducerRequest = { version: 1, accountId: accountId ?? nobody, operationKey, command };
      const answer = await port.run(request);
      if (!answer.ok) throw new Error(answer.refusal);
      expect(matchesProducerResult(request, producerResultSchema.parse(answer.value))).toBe(true);
      return answer.value;
    },
    async read<Q extends ProducerQuery>(query: Q) {
      const answer = await port.read(query);
      if (!answer.ok) throw new Error(answer.refusal);
      expect(PRODUCER_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
      return answer.value;
    },
  };
}
export type Hands = ReturnType<typeof hands>;
export const refused = (work: Promise<unknown>, code: ProducerRefusalCode) => expect(work).rejects.toThrow(new Error(code));

/** A world for each test and short ways to act in it. Names are new every time, because a database keeps them. */
export function stage(createWorld: () => ProducersWorld | Promise<ProducersWorld>) {
  let world: ProducersWorld, tag: string, visitor: Hands, mod: Hands;
  const member = async (handle: string, accountId?: string) => hands(world, await world.join(`${tag}_${handle}`, accountId));
  beforeEach(async () => {
    world = await createWorld();
    // A database keeps the switch that the test before turned off, and the claims that it left behind.
    await world.setSwitch(true);
    tag = `q${crypto.randomUUID().slice(0, 8)}`;
    visitor = hands(world, { accountId: null, memberId: nobody });
    mod = await member("mod");
    await world.setStanding(mod.accountId, { moderator: true });
  });
  const own = (name: string) => `${tag} ${name}`;
  const add = async (by: Hands, name = "Estate", country = "FR") => (await by.run({ kind: "add_page", name: own(name), country })).pageId;
  const claim = async (by: Hands, pageId: string) => (await by.run({ kind: "claim", pageId, statement: "I make the wine here." })).claimId!;
  /** What a moderator does who looked at the claim just now. The first moderator looks, so that a refusal is about the decision. */
  const decide = async (claimId: string, accept = true, by = mod) => {
    let after: string | undefined, claimsSeen: number | undefined;
    do {
      const { rows, next } = await mod.read({ view: "claims", state: "waiting", after });
      [claimsSeen, after] = [rows.find((row) => row.claimId === claimId)?.claimsMade, next ?? undefined];
    } while (claimsSeen === undefined && after !== undefined);
    return by.run({ kind: "decide_claim", claimId, accept, note: accept ? "The mail address fits." : "Nothing shows it.", claimsSeen: claimsSeen ?? 1 });
  };
  const endTeam = (claimId: string, falseClaim: boolean, by = mod) => by.run({ kind: "end_team", claimId, falseClaim, note: "Somebody else runs it." });
  const joinTeam = async (manager: Hands, pageId: string, who: Hands, role: ProducerRole) => {
    await manager.run({ kind: "invite", pageId, memberId: who.memberId, role });
    await who.run({ kind: "answer_invite", pageId, accept: true });
  };
  /** A page with a team: Mia manages it, Will writes for it. */
  const withTeam = async (name = "Estate") => {
    const [mia, will] = [await member(`mia${crypto.randomUUID().slice(0, 4)}`), await member(`will${crypto.randomUUID().slice(0, 4)}`)];
    const pageId = await add(mia, name);
    const claimId = await claim(mia, pageId);
    await decide(claimId);
    await joinTeam(mia, pageId, will, "writer");
    return { mia, will, pageId, claimId };
  };
  const page = (by: Hands, id: string) => by.read({ view: "page", id });
  const save = async (by: Hands, pageId: string, more: Partial<Extract<Said, { kind: "save_page" }>> = {}) => {
    const { page: now } = await page(by, pageId), expectedVersion = more.expectedVersion ?? now.pageVersion;
    if (expectedVersion === null) throw new Error("Nobody but a manager gets a version. Say which one this save stands on.");
    return by.run({ kind: "save_page", pageId, name: now.name, region: now.region, about: now.about, ...more, expectedVersion });
  };
  const photo = async (who: Hands, description: string | null = null) => ({ mediaId: await world.addPhoto(who.accountId), description });
  const team = async (by: Hands, id: string) => (await by.read({ view: "team", id })).members.map(({ memberId, role }) => [memberId, role]);
  const acts = async (by: Hands, id: string) => (await by.read({ view: "history", id })).rows.map(({ act }) => act).reverse();
  const invite = (by: Hands, pageId: string, who: Hands, role: ProducerRole = "writer") => by.run({ kind: "invite", pageId, memberId: who.memberId, role });
  const post = async (by: Hands, pageId: string) => {
    const answer = await world.writePost(by.accountId, pageId);
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value;
  };
  return {
    world: () => world, visitor: () => visitor, mod: () => mod, own, member, add, claim, decide, endTeam, joinTeam, withTeam, page, save, photo, team, acts, invite, post,
  };
}
