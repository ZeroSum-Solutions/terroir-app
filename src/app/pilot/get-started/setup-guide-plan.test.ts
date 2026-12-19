import { describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { guideHref, setupGuidePlan } from "./setup-guide-plan";

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
type Caps = WorkspaceContext["capabilities"];
const none: Caps = { receive: false, correct: false, service: false, count: false, collection: false };
const business = (capabilities: Partial<Caps>): WorkspaceContext => ({ kind: "business", tenantId: id(1), tenantName: "Sample Group", venueId: id(2), venueName: "Sample Venue", capabilities: { ...none, ...capabilities } });
const personal = (capabilities: Partial<Caps>): WorkspaceContext => ({ kind: "personal", tenantId: id(3), tenantName: "Sample Collector", venueId: null, capabilities: { ...none, ...capabilities } });

const cases: { name: string; context: WorkspaceContext; variant: string; steps: string[]; floor: string[] }[] = [
  { name: "service only", context: business({ service: true }), variant: "service", steps: [], floor: ["/pilot/service", "/pilot/discovery", "/pilot/start"] },
  { name: "receive and count", context: business({ receive: true, count: true }), variant: "manage", steps: ["/pilot/receiving", "/pilot/count"], floor: ["/pilot/discovery", "/pilot/start"] },
  { name: "correct only", context: business({ correct: true }), variant: "manage", steps: ["/pilot/receiving"], floor: ["/pilot/discovery", "/pilot/start"] },
  { name: "everything", context: business({ receive: true, correct: true, service: true, count: true, collection: true }), variant: "manage", steps: ["/pilot/receiving", "/pilot/service", "/pilot/count"], floor: ["/pilot/service", "/pilot/discovery", "/pilot/start"] },
  { name: "nothing", context: business({}), variant: "service", steps: [], floor: ["/pilot/discovery", "/pilot/start"] },
  { name: "personal with collection", context: personal({ collection: true }), variant: "personal", steps: ["/pilot/collection", "/pilot/start"], floor: ["/pilot/discovery"] },
  { name: "personal without collection", context: personal({}), variant: "personal", steps: ["/pilot/start"], floor: ["/pilot/discovery"] },
  { name: "personal never gains venue views", context: personal({ receive: true, service: true, count: true }), variant: "personal", steps: ["/pilot/start"], floor: ["/pilot/discovery"] },
];

describe("setupGuidePlan", () => {
  it.each(cases)("gates destinations by capability: $name", ({ context, variant, steps, floor }) => {
    const plan = setupGuidePlan(context);
    expect(plan.variant).toBe(variant);
    expect(plan.steps.map((step) => step.path)).toEqual(steps);
    expect(plan.floor.map((link) => link.path)).toEqual(floor);
    expect(plan.heading.length).toBeGreaterThan(0);
    expect(plan.notes.length).toBeGreaterThan(0);
    for (const step of plan.steps) expect(step.action.length).toBeGreaterThan(0);
  });

  it("describes receiving honestly", () => {
    const step = setupGuidePlan(business({ receive: true })).steps[0];
    expect(step.body).toContain("by hand or pasted as CSV");
    expect(step.body).toContain("not configured");
    expect(step.body).not.toMatch(/excel|xlsx|bulk import/i);
  });

  it("describes a count as a physical count against a cutoff", () => {
    const step = setupGuidePlan(business({ count: true })).steps.find((item) => item.path === "/pilot/count");
    expect(step?.body).toContain("physical count");
    expect(step?.body).toContain("cutoff");
    expect(step?.body).not.toContain("not a full count");
  });

  it("names the venue in the line for a venue workspace", () => {
    expect(setupGuidePlan(business({ receive: true })).line).toContain("Sample Venue");
    expect(setupGuidePlan(business({ service: true })).line).toContain("Sample Venue");
  });

  it("does not present place setup as something service alone allows", () => {
    const step = setupGuidePlan(business({ receive: true, service: true })).steps.find((item) => item.path === "/pilot/service");
    expect(step?.body).toContain("place access");
    expect(step?.body).toContain("assigned separately");
    const noService = setupGuidePlan(business({ count: true }));
    expect(noService.notes.join(" ")).not.toMatch(/places and pours are recorded from service/i);
    expect(noService.notes.join(" ")).toContain("place access");
  });

  it("makes no correction claim for a personal collection", () => {
    const step = setupGuidePlan(personal({ collection: true })).steps.find((item) => item.path === "/pilot/collection");
    expect(step?.body).not.toMatch(/correct|edit/i);
  });

  it("only promises a collection when the workspace has one", () => {
    const without = setupGuidePlan(personal({}));
    expect(without.heading).toBe("Your guide to Sample Collector");
    expect(without.line).not.toMatch(/keep track of the bottles you own/i);
    expect(setupGuidePlan(personal({ collection: true })).heading).toBe("Your collection guide");
  });

  it("only promises service in the heading when service is included", () => {
    expect(setupGuidePlan(business({ count: true })).heading).toBe("Set up Sample Venue");
    expect(setupGuidePlan(business({ receive: true })).heading).toBe("Set up Sample Venue");
    expect(setupGuidePlan(business({ count: true, service: true })).heading).toBe("Get ready for service");
  });

  it("labels discovery by what always works", () => {
    for (const context of [business({}), business({ service: true }), business({ receive: true }), personal({ collection: true })]) {
      const link = setupGuidePlan(context).floor.find((item) => item.path === "/pilot/discovery");
      expect(link?.label).toBe("Browse the wine available here");
      expect(link?.label).not.toMatch(/guest|occasion/i);
    }
  });

  it("links back to this guide with the workspace query", () => {
    expect(guideHref(business({}))).toBe(`/pilot/get-started?businessId=${id(1)}&venueId=${id(2)}`);
    expect(guideHref(personal({}))).toBe(`/pilot/get-started?tenantId=${id(3)}`);
  });
});
