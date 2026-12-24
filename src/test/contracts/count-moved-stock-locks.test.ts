// @vitest-environment node
//
// Source check of migration 0191's premise: the sealed count compares posting versions under the venue row lock, which is only
// sound if every command that posts stock, and the count's own begin and commit, take that row first. This reads the migrations;
// the live suite src/adapters/pilot/count-moved-stock-live.test.ts holds the row open and shows each command waiting for it.
// The venue row is taken FOR UPDATE by receipts (and reversals) and FOR NO KEY UPDATE by every other writer; the two modes
// conflict with each other and with themselves, so all of them take turns.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const migration = (name: string) => readFileSync(join(process.cwd(), "supabase/migrations", name), "utf8").replace(/\s+/g, " ");
const VENUE_LOCK = /from public\.venues \w+ where \w+\.id=\w+ and \w+\.business_id=\w+ and \w+\.archived_at is null for (update|no key update)/;

/** The text of `create function <name>` up to the next `create function`. */
function body(text: string, name: string): string {
  const start = text.indexOf(`create function ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  const next = text.indexOf("create function ", start + 10);
  return text.slice(start, next < 0 ? undefined : next);
}
const lockMode = (text: string) => text.match(VENUE_LOCK)?.[1];

describe("every stock writer takes the venue row before it reads or posts", () => {
  it("receipts and reversals (0153) take it FOR UPDATE, after the grant and the tenant", () => {
    const receipt = body(migration("0153_stock_ledger.sql"), "public.pilot_commit_receipt");
    expect(lockMode(receipt)).toBe("update");
    expect(receipt.indexOf("from public.scope_grants")).toBeLessThan(receipt.indexOf("from public.tenants"));
    expect(receipt.indexOf("from public.tenants")).toBeLessThan(receipt.search(VENUE_LOCK));
    // A reversal is the same command with kind 'reverse'.
    expect(receipt).toContain("command_kind='reverse'");
    // The later wrappers add checks and call the earlier command; none of them posts on its own.
    expect(migration("0155_physical_service_commands.sql")).toContain("stock_internal.pilot_commit_receipt_v1(");
  });

  it("the physical scope lock (0154) takes it FOR NO KEY UPDATE, and the service, count, write-off and open commands call it", () => {
    expect(lockMode(body(migration("0154_physical_stock_foundation.sql"), "stock_internal.lock_physical_scope"))).toBe("no key update");
    expect(migration("0187_undo_before_count.sql")).toContain("g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'service')");
    expect(migration("0156_count_sessions.sql")).toContain("stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'count')");
    for (const file of ["0176_service_write_offs.sql", "0177_write_off_guards.sql"]) expect(migration(file)).toContain("lock_physical_scope(p_tenant_id,p_venue_id,'service')");
  });

  it("count begin and commit (0168) go through the physical scope lock before anything is read", () => {
    const text = migration("0168_exact_count_slices.sql");
    expect(body(text, "stock_internal.lock_exact_count_scope")).toContain("stock_internal.lock_physical_scope(t,v,'count')");
    expect(text.match(/g:=stock_internal\.lock_exact_count_scope\(p_tenant_id,p_venue_id\)/g)).toHaveLength(2);
  });

  it("a sealed bottle's move (0167) takes the venue row before anything is read", () => {
    const text = migration("0167_venue_sealed_placement.sql"), move = body(text, "public.pilot_commit_venue_place");
    expect(lockMode(body(text, "stock_internal.lock_venue_place_scope"))).toMatch(/update$/);
    expect(move).toContain("stock_internal.lock_venue_place_scope(");
    expect(move.indexOf("lock_venue_place_scope(")).toBeLessThan(move.search(/ from public\./));
  });

  it("agent receipts, counts and their undo (0170, 0172, 0196) take the venue row before the writer", () => {
    expect(lockMode(body(migration("0170_agent_receiving_proposals.sql"), "agent_internal.lock_venue_authority"))).toBe("update");
    const first = "agent_internal.lock_venue_authority(p_business_id,p_venue_id)";
    for (const [file, names] of [["0172_agent_count_proposals.sql", ["count_propose", "count_confirm", "count_undo"]], ["0196_ask_count_baseline.sql", ["count_propose", "count_confirm"]]] as const) {
      for (const name of names) {
        const text = body(migration(file), `agent_internal.${name}`);
        expect(text, `${file} ${name}`).toContain(first);
        expect(text.indexOf(first), `${file} ${name}`).toBeLessThan(text.indexOf("from public.agent_proposals"));
      }
    }
  });

  it("0191 adds no lock of its own: its checks run inside the count command, after the lock was taken", () => {
    const text = migration("0191_count_moved_stock.sql");
    expect(text).not.toMatch(/for (no key )?update|advisory/i);
    expect(text.indexOf("pilot_commit_count_before_moved_stock(p_tenant_id")).toBeLessThan(text.indexOf("count_outside(base.session_id)"));
  });

  it("the matcher notices a lock that is removed", () => {
    expect(lockMode("from public.venues v where v.id=p and v.business_id=t and v.archived_at is null for update")).toBe("update");
    expect(lockMode("from public.venues v where v.id=p and v.business_id=t and v.archived_at is null")).toBeUndefined();
  });
});
