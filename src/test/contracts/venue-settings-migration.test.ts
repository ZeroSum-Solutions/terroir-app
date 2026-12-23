import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { costCurrencySchema } from "@/domains/pilot/receiving/cost";
import { TIME_ZONE_NAME } from "@/domains/pilot/venue-settings/time-zone-name";

/** Source checks on migration 0179. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const up = sql("migrations", "0179_venue_settings.sql"), down = sql("migrations", "down", "0179_venue_settings.down.sql"), suite = sql("tests", "0179_venue_settings.sql");
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
};
const kinds = (text: string) => between(text, "check(kind in (", ")").match(/'[a-z_]+'/g);

describe("migration 0179", () => {
  it("adds one request kind to 0175's, and the down file puts 0175's back", () => {
    const before = kinds(sql("migrations", "0175_restaurant_onboarding.sql"));
    expect(kinds(up)).toEqual([...before!, "'venue_settings'"]);
    expect(kinds(down)).toEqual(before);
  });
  it("shares its currency list with the cost contract, in the table and in the command check", () => {
    expect(up.split(`(${costCurrencySchema.options.map((code) => `'${code}'`).join(",")})`).length - 1).toBe(2);
  });
  it("checks a zone name's shape as the app does, in the table and in the command check", () => {
    const shape = "~ '^[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+){1,2}$'";
    expect(up.split(shape).length - 1).toBe(2);
    expect(up).toContain("time_zone !~ '^Etc/'");
    expect(up).toContain("p !~ '^Etc/'");
    expect(TIME_ZONE_NAME.source).toContain("(?!Etc\\/)");
    expect(TIME_ZONE_NAME.source.replaceAll("\\/", "/").replace("(?!Etc/)", "").replace("(?:", "(")).toBe(shape.slice(3, -1));
  });
  it("gives nothing a default", () => {
    expect(between(up, "create table public.pilot_venue_settings", "\n);")).not.toMatch(/\bdefault\b/i);
  });
  it("changes nothing before the down file's guard, and locks in the order a save does", () => {
    const before = down.slice(0, down.indexOf("do $$begin")).replace(/^--.*$/gm, "");
    expect(before).not.toMatch(/\b(delete|truncate|drop|update|alter)\b/i);
    expect(before.trim().split("\n")).toEqual([
      "select scope_internal.grant_membership_gate(true);",
      "lock table public.pilot_setup_requests,public.pilot_venue_settings in access exclusive mode;",
    ]);
  });
  it("tests the down file's own guard, word for word", () => {
    const guard = between(down, "do $$begin", "end $$;");
    expect(guard).toContain("VENUE_SETTINGS_DOWN_REQUIRES_NO_ROWS");
    expect(between(suite, "do $$begin", "end $$;")).toBe(guard);
  });
});
