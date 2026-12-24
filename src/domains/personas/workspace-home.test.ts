import { describe, expect, it } from "vitest";
import { homeActions } from "./workspace-home";
import type { WorkspaceContext } from "./workspace-context";
const context: WorkspaceContext = { kind: "business", tenantId: "a", tenantName: "T", venueId: "b", venueName: "V", capabilities: { service: true, count: true, receive: false, correct: false, collection: false } };
describe("home presentation decisions", () => {
  it("orders only actual capabilities by preferred goal", () => { const paths = homeActions(context, { version: 1, mode: "service", serviceRole: "server", goal: "reconcile" }).map(a => a.path); expect(paths).toEqual(["/pilot/count", "/pilot/service", "/pilot/discovery"]); });
  it("names receiving by what the person may do there", () => {
    const label = (receive: boolean, correct: boolean) => homeActions({ ...context, capabilities: { ...context.capabilities, receive, correct } }, null).find(a => a.path === "/pilot/receiving")?.label;
    expect([label(true, true), label(true, false), label(false, true), label(false, false)]).toEqual(["Receive stock", "Receive stock", "Correct receipts", undefined]);
  });
  it("makes discovery available without granting service to a personal workspace", () => { const paths = homeActions({ ...context, kind: "personal", venueId: null, capabilities: { ...context.capabilities, collection: false } }, { version: 1, mode: "collector", goal: "browse" }).map(a => a.path); expect(paths).toEqual(["/pilot/discovery"]); });
});
