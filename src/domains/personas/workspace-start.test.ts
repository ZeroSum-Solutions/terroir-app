import { describe, expect, it } from "vitest";
import { defaultPreference } from "./preferences";
import { selectedWorkspace, type WorkspaceContext } from "./workspace-context";
import { preferredWorkspace, usablePreference } from "./workspace-start";

const business: WorkspaceContext = { kind: "business", tenantId: "00000000-0000-4000-8000-000000000001", tenantName: "Venue", venueId: "00000000-0000-4000-8000-000000000002", venueName: "North", capabilities: { service: true, receive: true, count: false, correct: false, collection: false } };
const personal: WorkspaceContext = { kind: "personal", tenantId: "00000000-0000-4000-8000-000000000003", tenantName: "Mine", venueId: null, capabilities: { service: false, receive: false, count: false, correct: false, collection: true } };

describe("presentation starting view", () => {
  it("cannot turn the owner presentation label into count permission", () => {
    const preference = { ...defaultPreference("service"), serviceRole: "owner" as const, goal: "reconcile" as const };
    expect(preferredWorkspace(preference, business)).toEqual({ path: "/pilot/service" });
    expect(preferredWorkspace(preference, { ...business, capabilities: { ...business.capabilities, count: true } })).toEqual({ path: "/pilot/count" });
  });
  it("cannot turn a venue grant into personal ownership or the reverse", () => {
    expect(preferredWorkspace(defaultPreference("collector"), business)).toHaveProperty("notice");
    expect(preferredWorkspace(defaultPreference("service"), personal)).toHaveProperty("notice");
    expect(preferredWorkspace(defaultPreference("collector"), personal)).toEqual({ path: "/pilot/collection" });
  });
  it("keeps provider-free discovery available and stock service capability-bound", () => {
    expect(preferredWorkspace(defaultPreference("discovery"), personal)).toEqual({ path: "/pilot/discovery" });
    expect(preferredWorkspace(defaultPreference("service"), business)).toEqual({ path: "/pilot/service" });
    expect(preferredWorkspace(defaultPreference("service"), { ...business, capabilities: { ...business.capabilities, service: false } })).toEqual({ path: "/pilot/receiving" });
  });
  it.each([
    ["Service first", { service: true, receive: true, count: true }, "/pilot/service"],
    ["then Receive", { receive: true, count: true }, "/pilot/receiving"],
    ["Receive for someone who only corrects receipts", { correct: true, count: true }, "/pilot/receiving"],
    ["then Count", { count: true }, "/pilot/count"],
    ["else Today", {}, "/pilot/today"],
  ])("opens work with wine by what the person may do: %s", (_name, may, path) => {
    const capabilities = { service: false, receive: false, count: false, correct: false, collection: false, ...may };
    expect(preferredWorkspace(defaultPreference("service"), { ...business, capabilities })).toEqual({ path });
  });
  it("keeps a saved goal only while the person can still use it here", () => {
    const counter = { ...defaultPreference("service"), serviceRole: "owner" as const, goal: "reconcile" as const };
    expect(usablePreference(counter, { ...business, capabilities: { ...business.capabilities, count: true } })).toEqual(counter);
    expect(usablePreference(counter, business)).toEqual({ ...counter, goal: "find" });
    const pourer = { ...counter, goal: "pour" as const };
    expect(usablePreference(pourer, business)).toEqual(pourer);
    expect(usablePreference(pourer, { ...business, capabilities: { ...business.capabilities, service: false } })).toEqual({ ...pourer, goal: "find" });
    expect(usablePreference(defaultPreference("discovery"), business)).toEqual(defaultPreference("discovery"));
  });
  it("rejects duplicate, mixed and unknown scope selectors", () => {
    const contexts = [business, personal];
    expect(selectedWorkspace(contexts, new URLSearchParams(`businessId=${business.tenantId}&venueId=${business.venueId}`))).toBe(business);
    expect(selectedWorkspace(contexts, new URLSearchParams(`tenantId=${personal.tenantId}`))).toBe(personal);
    const lettered: WorkspaceContext[] = [{ ...business, tenantId: "abcdefab-0000-4000-8000-00000000000a", venueId: "abcdefab-0000-4000-8000-00000000000b" }, { ...personal, tenantId: "abcdefab-0000-4000-8000-00000000000c" }];
    expect(selectedWorkspace(lettered, new URLSearchParams(`businessId=${lettered[0].tenantId.toUpperCase()}&venueId=${lettered[0].venueId!.toUpperCase()}`))).toBe(lettered[0]);
    expect(selectedWorkspace(lettered, new URLSearchParams(`tenantId=${lettered[1].tenantId.toUpperCase()}`))).toBe(lettered[1]);
    expect(selectedWorkspace(contexts, new URLSearchParams(`tenantId=${personal.tenantId}&tenantId=${personal.tenantId}`))).toBeNull();
    expect(selectedWorkspace(contexts, new URLSearchParams(`tenantId=${personal.tenantId}&businessId=${business.tenantId}`))).toBeNull();
    expect(selectedWorkspace(contexts, new URLSearchParams(`businessId=${business.tenantId}`))).toBeNull();
    expect(selectedWorkspace(contexts, new URLSearchParams("tenantId=unknown"))).toBeNull();
  });
});
