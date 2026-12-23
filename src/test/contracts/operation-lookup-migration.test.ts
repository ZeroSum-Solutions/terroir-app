import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OPERATION_KINDS } from "@/domains/custody/operation-lookup";

/** Source checks on migration 0190. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", "migrations", ...path), "utf8");
const up = sql("0190_operation_lookup.sql"), down = sql("down", "0190_operation_lookup.down.sql");
const signature = "public.pilot_read_operation(uuid,uuid,uuid)";

describe("migration 0190", () => {
  it("asks a right for exactly the kinds the contract knows", () => {
    const rights = up.slice(up.indexOf("and case"), up.indexOf("else false end"));
    const kinds = [...rights.matchAll(/'([a-z_0-9]+)'/g)].map((match) => match[1]);
    expect(kinds.toSorted()).toEqual([...OPERATION_KINDS].toSorted());
  });
  it("takes the three arguments by the names the adapter sends", () => {
    expect(up).toContain("create function public.pilot_read_operation(p_business_id uuid,p_venue_id uuid,p_operation_key uuid)");
  });
  it("adds one read-only function for signed-in people and nothing else", () => {
    expect(up).toContain("returns jsonb language plpgsql stable security definer set search_path=''");
    expect(up.match(/\bcreate\b/g)).toHaveLength(1);
    expect(up).toContain(`revoke all on function ${signature} from public,anon,authenticated,service_role;`);
    expect(up.match(/^grant .*$/gm)).toEqual([`grant execute on function ${signature} to authenticated;`]);
    expect(up).not.toMatch(/\b(insert|update|delete|alter|drop|for share)\b/i);
  });
  it("says in the database what the second answer does not mean", () => {
    const comment = up.slice(up.indexOf("comment on function")).replaceAll(/'\n\s*'/g, "");
    expect(comment).toContain("true only at this moment: the request may still be on its way");
    expect(comment).toContain("No caller may take a new key or call the entry lost on it; only send the same entry again under the same key.");
    expect(comment).toContain("If that is refused, the entry stays unresolved, never lost.");
    expect(comment).toContain("also the answer for an entry the caller can no longer see");
  });
  it("is removed by its down file", () => {
    expect(down.match(/^drop .*$/gm)).toEqual([`drop function ${signature};`]);
  });
});
