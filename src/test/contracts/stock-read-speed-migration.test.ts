import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { STOCK_ROW_CAP } from "@/domains/custody/stock-read";

/** Source checks on migration 0186. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", "migrations", ...path), "utf8");
const up = sql("0186_stock_read_speed.sql"), down = sql("down", "0186_stock_read_speed.down.sql"), before = sql("0174_agent_stock_summary.sql");
/** The summary function with its grants and comment, from its create line to the end of the file. */
const summary = (text: string) => text.slice(text.search(/create (or replace )?function public\.pilot_stock_summary/));

const lines = (...text: string[]) => text.join("\n");

/** 0174's text with each replacement made exactly once. */
function edited(replacements: [string, string][]): string {
  return replacements.reduce((text, [from, to]) => {
    expect(text.split(from), from).toHaveLength(2);
    return text.replace(from, () => to);
  }, summary(before));
}
// The function is in use, so it is replaced, and authenticated keeps its right to call it throughout.
const inUse: [string, string][] = [
  ["create function public.pilot_stock_summary", "create or replace function public.pilot_stock_summary"],
  ["from public,anon,authenticated,service_role;", "from public,anon,service_role;"],
];

describe("migration 0186", () => {
  it("puts 0174's stock summary back word for word", () => {
    expect(summary(down)).toBe(edited(inUse));
  });
  it("changes nothing in the summary but how it finds a lot's receipt", () => {
    expect(summary(up)).toBe(edited([...inUse,
      [lines(
        "  -- Once per lot, not once per row: each lookup is by primary key.",
      ), lines(
        "  -- Once per lot, not once per row: each lookup is by primary key. The receipt too: it is found by its id behind a",
        "  -- fence (offset 0) and its business and venue are compared in lots, so no plan can walk a business's receipts here.",
      )],
      [lines(
        "    rl.package_volume_ml as line_volume_ml,rl.identity_snapshot",
      ), lines(
        "    rl.package_volume_ml as line_volume_ml,rl.identity_snapshot,r.id as found_receipt,r.owner_tenant_id as receipt_owner,",
        "    r.venue_id as receipt_venue",
      )],
      [lines(
        "   join public.receipt_lines rl on rl.id=d.receipt_line_id",
      ), lines(
        "   join public.receipt_lines rl on rl.id=d.receipt_line_id",
        "   left join lateral (select x.id,x.owner_tenant_id,x.venue_id from public.receipts x where x.id=rl.receipt_id offset 0) r on true",
      )],
      [lines(
        "  join public.receipts r on r.id=li.receipt_id and r.owner_tenant_id=li.line_owner and r.venue_id=li.line_venue",
        "  where sb.kind='available_sealed' and sb.active and sb.unit_kind='package' and sb.quantity>=0",
      ), lines(
        "  where sb.kind='available_sealed' and sb.active and sb.unit_kind='package' and sb.quantity>=0",
      )],
      [lines(
        "   and r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id",
      ), lines(
        "   and li.found_receipt is not null and li.receipt_owner=p_business_id and li.receipt_venue=p_venue_id",
      )],
      [lines(
        " 'Agent stock summary (0174): under the caller''s row security, the venue''s sealed balances at active places, its '",
      ), lines(
        " 'Agent stock summary (0174, 0186): under the caller''s row security, the venue''s sealed balances at active places, its '",
      )],
    ]));
  });
  it("allows the reader's cap and nothing above it", () => {
    expect(up.match(/p_cap > (\d+)/)?.[1]).toBe(String(STOCK_ROW_CAP));
  });
  it("removes everything it adds", () => {
    const names = (text: string, verb: string) => [...text.matchAll(new RegExp(`^${verb} (?:function|index) (?:public\\.)?(\\w+)`, "gm"))].map((m) => m[1]).sort();
    expect(names(up, "create")).toEqual(["physical_bottles_live_idx", "pilot_stock_live_bottles"]);
    expect(names(down, "drop")).toEqual(names(up, "create"));
  });
});
