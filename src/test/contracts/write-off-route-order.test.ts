import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WINDOW_EVENT_KINDS } from "@/adapters/pilot/reconciliation/live-window-read";

/**
 * A write-off that reconciliation cannot see looks like missing stock, and an open bottle
 * written off between two counts fails the coverage check. So the service route may accept
 * write-offs only once the live window reads them.
 */
describe("write-offs open on the service route after reconciliation reads them", () => {
  it("keeps the route closed while the live window leaves write-offs out", () => {
    const route = readFileSync("src/app/api/pilot/service/route.ts", "utf8");
    const routeOpen = /["'`]write_off["'`]/.test(route);
    const windowReads = (WINDOW_EVENT_KINDS as readonly string[]).includes("write_off");
    expect(routeOpen && !windowReads).toBe(false);
  });
});
