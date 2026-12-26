import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { AGE_RULE, MEMBER_CONSENT, MEMBER_DATA_REGION, NEW_PROFILE_AUDIENCE, PERSONAL_WORKSPACE_NAME, RESERVED_HANDLES } from "@/domains/pilot/people/port";

/** Source checks on migration 0199 that the general ones can't make. The pgTAP suite proves behaviour on a database. */
const sql = readFileSync(join(process.cwd(), "supabase/migrations/0199_member_profiles.sql"), "utf8");
const body = (name: string) => {
  const start = sql.indexOf(`create function ${name}(`), end = sql.indexOf("$$;", start);
  if (start < 0 || end < 0) throw new Error(`function not found: ${name}`);
  return sql.slice(start, end);
};
const expectOrder = (text: string, parts: string[]) => {
  const at = parts.map((part) => text.indexOf(part));
  expect(parts.filter((_, index) => at[index]! < 0)).toEqual([]);
  expect(at).toEqual([...at].sort((a, b) => a - b));
};

describe("migration 0199", () => {
  it("holds the People port's reserved handles, versions and names", () => {
    const list = body("member_internal.handle_reserved").split("array[")[1]!;
    expect([...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1])).toEqual([...RESERVED_HANDLES]);
    expect(sql).toContain(`select '${AGE_RULE.version}','${MEMBER_CONSENT.purpose}','${MEMBER_CONSENT.version}','${MEMBER_DATA_REGION}'`);
    expect(sql).toContain(`values('personal','${PERSONAL_WORKSPACE_NAME}')`);
    expect(sql).toContain(`audience text not null default '${NEW_PROFILE_AUDIENCE}'`);
  });

  it("ignores exactly what Unicode calls ignorable when it compares a name with our labels", () => {
    const text = body("member_internal.ignorable");
    const single = /p in \(([^)]+)\)/.exec(text)![1]!.split(",").map(Number);
    const ranges = [...text.matchAll(/p between (0x[0-9a-f]+) and (0x[0-9a-f]+)/g)].map((match) => [Number(match[1]), Number(match[2])] as const);
    const differs = Array.from({ length: 0x110000 }, (_, point) => point).filter((point) =>
      (single.includes(point) || ranges.some(([from, to]) => point >= from && point <= to))
        !== /\p{Default_Ignorable_Code_Point}/u.test(String.fromCodePoint(point)));
    expect(differs).toEqual([]);
  });

  it("takes the account lock first and the grant gate last, and only when a grant must be written", () => {
    // The gate is one lock for every restaurant. A refused join, or one that finds its grant ready, must never hold it.
    expectOrder(body("public.join_terroir"), ["member_internal.lock_account()", "setup_internal.caller_actor(true)", "member_internal.replay(",
      "'PEOPLE_RULES_CHANGED'", "'PEOPLE_AGE_NEEDED'", "'PEOPLE_CONSENT_NEEDED'", "'PEOPLE_HANDLE_RESERVED'", "'PEOPLE_HANDLE_TAKEN'",
      "insert into public.member_profiles", "member_internal.personal_scope(a)"]);
    expectOrder(body("member_internal.personal_scope"), ["for no key update", "if ready then return t;end if;",
      "scope_internal.grant_membership_gate(true)", "insert into public.tenants"]);
    expect(sql.split("grant_membership_gate(true)")).toHaveLength(2);
  });
});
