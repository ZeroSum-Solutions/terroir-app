import { beforeEach, expect } from "vitest";

import type { ProducersWorld } from "./fake";
import {
  matchesProducerResult, PRODUCER_VIEWS, producerResultSchema,
  type ProducerCommand, type ProducerQuery, type ProducerRefusalCode, type ProducerRequest, type ProducerRole,
} from "./port";

export const nobody = "00000000-0000-4000-8000-000000000000";
type Who = { accountId: string | null; memberId: string };

/** One account's hands on the port. Every answer must fit its schema and prove its request. A refusal is thrown as its code. */
export function hands(world: ProducersWorld, { accountId, memberId }: Who) {
  const port = world.as(accountId);
  return {
    accountId: accountId ?? nobody, memberId,
    async run(command: ProducerCommand, operationKey: string = crypto.randomUUID()) {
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
  const save = async (by: Hands, pageId: string, more: Partial<Extract<ProducerCommand, { kind: "save_page" }>> = {}) => {
    const { page: now } = await page(by, pageId);
    return by.run({ kind: "save_page", pageId, expectedVersion: now.pageVersion, name: now.name, region: now.region, about: now.about, ...more });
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
