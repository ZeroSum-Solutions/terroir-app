import { describe, expect, it } from "vitest";

import { turnContext, USER, MEMBER, BUSINESS, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { ALLOWED_DATA_CLASSES, DEFAULT_ALLOWED_DATA_CLASSES, type AllowedDataClass } from "./policy";
import { createRefRegistry } from "./ref-map";
import { buildSystemPrompt, GENERAL_KNOWLEDGE_LABEL, placeLines } from "./system-prompt";

// 2026-12-24 14:05 UTC is 06:05 in Los Angeles and 15:05 in Berlin.
const NOW = new Date("2026-12-24T14:05:00Z");
const defaults = new Set<AllowedDataClass>(DEFAULT_ALLOWED_DATA_CLASSES);

function contextAt(timezone: string, extra: Record<string, unknown> = {}, role = "staff", route = "/pilot/service") {
  const base = turnContext({ capabilities: ["can_view_catalog", "can_service"] });
  return { ...base, actor: { ...base.actor, role }, place: { ...base.place, timezone, ...extra }, screen: { route } } as never;
}

function promptFor(context: never, allowed: ReadonlySet<AllowedDataClass> = defaults): string {
  return buildSystemPrompt(context, allowed, placeLines(context, allowed, createRefRegistry()), NOW);
}

describe("the live system prompt", () => {
  it("gives the current time in the venue zone, not the server zone", () => {
    expect(promptFor(contextAt("America/Los_Angeles"))).toContain("Thursday, December 24, 2026 at 6:05 AM (America/Los_Angeles)");
    expect(promptFor(contextAt("Europe/Berlin"))).toContain("3:05 PM (Europe/Berlin)");
  });

  it("labels UTC when the zone can't be read", () => {
    expect(promptFor(contextAt("Not/AZone"))).toContain("2:05 PM (UTC, because the venue's time zone isn't set)");
  });

  it("states the role and rights in plain words and hides cost when the person may not see it", () => {
    const prompt = promptFor(contextAt("UTC"));
    expect(prompt).toContain("the venue's staff");
    expect(prompt).toContain("They may look up wines, pour, open and close bottles.");
    expect(prompt).toContain("They may not see costs");
    expect(promptFor(contextAt("UTC", {}, "stranger"))).toContain("a team member with limited rights");
    expect(prompt).not.toMatch(/can_service|can_view_catalog/);
  });

  it("names the screen and what Ask cannot do with it, and where to go instead", () => {
    const service = promptFor(contextAt("UTC", {}, "staff", "/pilot/service"));
    expect(service).toContain("the Service screen");
    expect(service).toContain("is done on this screen, not in chat");
    expect(service).toContain("name the screen to open instead of saying it isn't set up");
    expect(promptFor(contextAt("UTC", {}, "staff", "/pilot/team"))).toContain("Access for people is changed on this screen, never in chat.");
    expect(promptFor(contextAt("UTC", {}, "staff", "/pilot/elsewhere"))).toContain("a screen Ask doesn't know");
  });

  it("leaves the screen out when the route may not be sent", () => {
    const prompt = promptFor(contextAt("UTC"), new Set<AllowedDataClass>(["conversation_text"]));
    expect(prompt).not.toContain("Service screen");
  });

  it("allows general wine knowledge only after the fixed label", () => {
    const prompt = promptFor(contextAt("UTC"));
    expect(prompt).toContain(`"${GENERAL_KNOWLEDGE_LABEL}"`);
    expect(GENERAL_KNOWLEDGE_LABEL).toBe("General wine knowledge, not from your records:");
    expect(prompt).toMatch(/Never put a stock level, price/);
  });

  it("keeps the health rule", () => {
    expect(promptFor(contextAt("UTC"))).toMatch(/medical condition[\s\S]*pregnancy/);
  });

  it("carries no id, person name or email", () => {
    const prompt = promptFor(contextAt("UTC", { venueName: "Cellar Door a@b.example" }), new Set(ALLOWED_DATA_CLASSES));
    for (const id of [USER, MEMBER, BUSINESS, VENUE]) expect(prompt).not.toContain(id);
    expect(prompt).not.toMatch(/[a-z]@b\.example/);
  });
});

describe("the venue name", () => {
  it("is off by default and only sent with the venue_profile class", () => {
    expect(DEFAULT_ALLOWED_DATA_CLASSES).not.toContain("venue_profile");
    const context = contextAt("UTC", { venueName: "Cellar Door" });
    expect(promptFor(context)).not.toContain("Cellar Door");
    expect(promptFor(context, new Set<AllowedDataClass>([...DEFAULT_ALLOWED_DATA_CLASSES, "venue_profile"]))).toContain("Venue name: Cellar Door");
  });

  it("is cleaned of ids, emails and control characters and capped", () => {
    const allowed = new Set<AllowedDataClass>([...DEFAULT_ALLOWED_DATA_CLASSES, "venue_profile"]);
    const dirty = `Bar\n${VENUE} x@y.example ${"z".repeat(200)}`;
    const line = placeLines(contextAt("UTC", { venueName: dirty }), allowed, createRefRegistry()).find((l) => l.startsWith("Venue name:")) ?? "";
    expect(line).not.toContain(VENUE);
    expect(line).not.toContain("@");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThanOrEqual("Venue name: ".length + 80);
  });

  it("is left out when the context has none", () => {
    const allowed = new Set<AllowedDataClass>([...DEFAULT_ALLOWED_DATA_CLASSES, "venue_profile"]);
    expect(placeLines(contextAt("UTC"), allowed, createRefRegistry()).some((l) => l.startsWith("Venue name"))).toBe(false);
  });
});
