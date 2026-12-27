// @vitest-environment node
// `land-slice`: which files a cloud thread may land itself.
import { describe, expect, it } from "vitest";

import { changedFiles, ordinaryLane, refusals } from "../../../scripts/local/land-slice.mjs";

describe("landing a consumer slice", () => {
  it.each([
    ["src/app/pilot/storage/page.tsx", "L5"],
    ["src/app/pilot/storage/unit/grid.module.css", "L5"],
    ["src/app/pilot/wines/entry.ts", "L4"],
    ["src/domains/pilot/feed/fake.ts", "L9"],
    ["src/domains/pilot/feed/fake.test.ts", "L9"],
    ["src/domains/pilot/inbox/fake-notices.ts", "L10"],
    ["src/domains/pilot/inbox/fake-notices.test.ts", "L10"],
    ["src/domains/pilot/producers/fake-team-2.ts", "L11"],
    ["e2e/pilot-clubs.test.ts", "L12"],
  ])("lets a lane land %s", (path, lane) => expect(ordinaryLane(path)).toBe(lane));

  it.each([
    "src/domains/pilot/storage/port.ts", "src/domains/pilot/storage/rules.ts", "src/domains/pilot/storage/rules.test.ts",
    "src/domains/pilot/inbox/fakes.ts", "src/domains/pilot/inbox/fake.rules.ts", "src/domains/pilot/inbox/notices-fake.ts",
    "src/domains/pilot/inbox/fake-.ts", "src/domains/pilot/inbox/fake-notices/rules.ts", "src/domains/pilot/inbox/hands.test-helper.ts",
    "src/domains/pilot/inbox/fake-hands.test-helper.ts", "src/domains/pilot/inbox/fake-Rules.ts", "src/domains/pilot/inbox/fake/rules.ts",
    "src/domains/pilot/market/fake-offers.ts", "src/adapters/pilot/inbox/fake-notices.ts", "src/app/api/pilot/inbox/fake-notices.ts",
    "src/adapters/pilot/storage/store.ts", "src/app/api/pilot/storage/route.ts", "src/app/pilot/storage/route.ts",
    "src/app/pilot/people/join/page.tsx", "src/app/pilot/market/page.tsx", "src/app/pilot/home/page.tsx",
    "src/app/pilot/layout.tsx", "src/app/pilot/cellar/page.tsx", "src/app/login/page.tsx", "src/proxy.ts",
    "supabase/migrations/0198_member_profiles.sql", "package.json", ".github/workflows/rebuild-source.yml",
    "scripts/local/land-slice.mjs", "AGENTS.md", "docs/feature-ledger.json", "e2e/pilot-discovery.test.ts",
    "src/app/pilot/storage/logo.svg", "src/app/pilot/people/layout.tsx", "src/app/pilot/people/template.tsx",
    "src/app/pilot/safety/layout.tsx", "src/app/pilot/producers/layout.tsx", "src/app/pilot/people/join-form.tsx",
    "src/app/pilot/people/(auth)/join/page.tsx", "src/app/pilot/safety/desk/page.tsx", "src/app/pilot/producers/manage/page.tsx",
    "src/app/pilot/collection/collection-gate.tsx", "e2e/pilot-people.test.ts", "e2e/pilot-wines.test.ts",
  ])("keeps %s for the lead", (path) => expect(ordinaryLane(path)).toBeNull());

  const plain = (...paths: string[]) => paths.map((path) => ({ path, mode: "100644" }));
  const screen = "src/app/pilot/storage/page.tsx";

  it("lets a lane land its own screens, deletions included", () => {
    expect(refusals([...plain(screen), { path: "src/app/pilot/storage/old.tsx", mode: "000000" }], "cloud/l5-3")).toEqual([]);
  });

  it.each(["cloud/p-3", "cloud/s-0198", "cloud/platform-3", "cloud/l13-2", "cloud/l99-1", "cloud/l5", "HEAD", "main", "claude/l5-3"])(
    "refuses the branch %s", (branch) => expect(refusals(plain(screen), branch)).toHaveLength(1));

  it("refuses no files, a protected file, another lane's file and a link", () => {
    expect(refusals([], "cloud/l5-3")).toEqual(["no changed files"]);
    expect(refusals(plain(screen, "src/proxy.ts"), "cloud/l5-3")).toEqual(["protected: src/proxy.ts"]);
    expect(refusals(plain(screen, "src/app/pilot/feed/page.tsx"), "cloud/l5-3")).toEqual([
      "belongs to lane L9, not L5: src/app/pilot/feed/page.tsx",
    ]);
    expect(refusals([{ path: screen, mode: "120000" }], "cloud/l5-3")).toEqual([`not a plain file: ${screen}`]);
  });

  it("reads git's raw diff", () => {
    expect(changedFiles(`:000000 120000 0000000 abc1234 A\0${screen}\0:100644 000000 abc1234 0000000 D\0src/proxy.ts\0`)).toEqual([
      { path: screen, mode: "120000" }, { path: "src/proxy.ts", mode: "000000" },
    ]);
  });
});
