// @vitest-environment node
// `land-slice`: which files a cloud thread may land itself.
import { describe, expect, it } from "vitest";

import { ordinaryLane, refusals } from "../../../scripts/local/land-slice.mjs";

describe("landing a consumer slice", () => {
  it.each([
    ["src/app/pilot/storage/page.tsx", "L5"],
    ["src/app/pilot/storage/unit/grid.module.css", "L5"],
    ["src/app/pilot/wines/entry.ts", "L4"],
    ["src/domains/pilot/feed/fake.ts", "L9"],
    ["src/domains/pilot/feed/fake.test.ts", "L9"],
    ["e2e/pilot-clubs.test.ts", "L12"],
  ])("lets a lane land %s", (path, lane) => expect(ordinaryLane(path)).toBe(lane));

  it.each([
    "src/domains/pilot/storage/port.ts", "src/domains/pilot/storage/rules.ts", "src/domains/pilot/storage/rules.test.ts",
    "src/adapters/pilot/storage/store.ts", "src/app/api/pilot/storage/route.ts", "src/app/pilot/storage/route.ts",
    "src/app/pilot/people/join/page.tsx", "src/app/pilot/market/page.tsx", "src/app/pilot/home/page.tsx",
    "src/app/pilot/layout.tsx", "src/app/pilot/cellar/page.tsx", "src/app/login/page.tsx", "src/proxy.ts",
    "supabase/migrations/0198_member_profiles.sql", "package.json", ".github/workflows/rebuild-source.yml",
    "scripts/local/land-slice.mjs", "AGENTS.md", "docs/feature-ledger.json", "e2e/pilot-discovery.test.ts",
    "src/app/pilot/storage/logo.svg",
  ])("keeps %s for the lead", (path) => expect(ordinaryLane(path)).toBeNull());

  it("refuses one protected file, two lanes, no files, and any branch of P or S", () => {
    const screen = "src/app/pilot/storage/page.tsx";
    expect(refusals([screen, "src/domains/pilot/storage/fake.ts"], "cloud/l5-3")).toEqual([]);
    expect(refusals([screen, "src/proxy.ts"], "cloud/l5-3")).toEqual(["protected: src/proxy.ts"]);
    expect(refusals([screen, "src/app/pilot/feed/page.tsx"], "cloud/l5-3")).toEqual(["more than one lane: L5, L9"]);
    expect(refusals([], "cloud/l5-3")).toEqual(["no changed files"]);
    for (const branch of ["cloud/p-3", "cloud/s-1"]) expect(refusals([screen], branch)).toHaveLength(1);
    expect(refusals([screen], "cloud/people-3")).toEqual([]);
  });
});
