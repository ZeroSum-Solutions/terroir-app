// @vitest-environment node
//
// Three member accounts on the local stack, made and removed again. Only `pnpm verify:phase <this file>` runs it.
// Nobody joins here, because what joining writes can't be removed: the first journey of a connected lane does that.
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { myMembershipSchema } from "../../domains/pilot/people/port";

import { createPilotMembers, loadFreshRuntimeEnv, type PilotMembers } from "./pilot-fresh";
import { liveRunRequested, ownerTargetFor } from "./pilot-fresh-env";
import { runOwnerQuery, sqlLiteral } from "./pilot-fresh-sql";

const live = liveRunRequested();
let members: PilotMembers;

describe.skipIf(!live).sequential("member accounts (live)", () => {
  beforeAll(async () => { members = await createPilotMembers(); }, 30_000);
  afterAll(async () => {
    if (!members) return;
    expect(await members.cleanup()).toEqual({ kind: "removed" });
    const ids = Object.values(members.accounts).map(({ id }) => sqlLiteral(id)).join(", ");
    expect(runOwnerQuery(ownerTargetFor(loadFreshRuntimeEnv()), `select (select count(*) from auth.users where id in (${ids})),
      (select count(*) from member_internal.accounts where account_id in (${ids}))`)).toEqual(["0|0"]);
  }, 30_000);

  test("are marked, have no restaurant and have not joined", async () => {
    const { m1, m2, m3 } = members.accounts;
    expect(new Set([m1.id, m2.id, m3.id]).size).toBe(3);
    const { client } = await members.createJwtClient("m1");
    const { data, error } = await client.rpc("read_my_membership");
    expect(error).toBeNull();
    expect(myMembershipSchema.parse(data)).toEqual({ version: 1, view: "me", state: "not_joined", accountId: m1.id, marked: true });
    expect((await client.from("memberships").select("restaurant_id")).data).toEqual([]);
  });
});
