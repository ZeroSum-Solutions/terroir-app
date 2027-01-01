import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Decision } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { MySafety } from "./my-safety";
import { ana, bo, button, member, post, pretendSafety, run, settle, uuid } from "./safety-test-helpers";

const mod = uuid(3);
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  server = pretendSafety();
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "mod_test" });
  server.safety.moderators.add(mod);
});

afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const page = await mount(<MySafety />);
  await settle();
  return page;
}

const section = (title: string) => [...document.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title)!;
const rows = (title: string) => [...section(title).querySelectorAll("li")].map((row) => row.textContent ?? "");
const searchIn = (title: string) => section(title).querySelector<HTMLInputElement>('input[type="search"]');
const selectIn = (title: string) => section(title).querySelector<HTMLSelectElement>("select");

async function typeIn(title: string, value: string) {
  await act(async () => {
    const input = searchIn(title)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSelect(title: string, value: string) {
  await act(async () => {
    const select = selectIn(title)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function decide(item: { kind: "post"; id: string }, decision: Decision) {
  const answer = await server.safety.as(mod).read({ view: "case", item });
  if (!answer.ok) throw new Error(answer.refusal);
  await run(server.safety, mod, { kind: "decide", item, decision, note: "Reviewed.", seen: answer.value.seen });
}

describe("MySafety search and filters", () => {
  it("hides search controls when fewer than 2 rows are loaded", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    await open();
    expect(searchIn("Blocked people")).toBeNull();
    expect(searchIn("Muted people")).toBeNull();
    expect(searchIn("Your reports")).toBeNull();
    expect(searchIn("Decisions about you")).toBeNull();
  });

  it("filters blocked people with folded search, closes hidden unblock prompts, and surfaces off-screen errors", async () => {
    const renee = uuid(20);
    const luca = uuid(21);
    server.safety.join({ accountId: renee, memberId: member(renee), handle: "renee_cellar", displayName: "Renée Étoile" });
    server.safety.join({ accountId: luca, memberId: member(luca), handle: "luca_barolo", displayName: "Luca Barolo" });
    await run(server.safety, bo, { kind: "block", memberId: member(renee) }, { kind: "block", memberId: member(luca) });

    await open();
    expect(rows("Blocked people")).toHaveLength(2);

    // Folded Latin diacritic search finds Renée Étoile.
    await typeIn("Blocked people", "renee etoile");
    expect(rows("Blocked people")).toEqual([expect.stringContaining("Renée Étoile")]);
    expect(section("Blocked people").textContent).toContain("Showing 1 of 2 loaded blocked people");

    // Open unblock confirmation on Renée, then search for Luca -> confirmation closes cleanly.
    await click(button("Unblock Renée Étoile"));
    await settle();
    expect(section("Blocked people").querySelector('[role="group"]')).not.toBeNull();
    await typeIn("Blocked people", "luca");
    expect(section("Blocked people").querySelector('[role="group"]')).toBeNull();
    expect(rows("Blocked people")).toEqual([expect.stringContaining("Luca Barolo")]);

    // If an unblock fails and the user filters that person out, the alert stays visible at section level.
    server.next = ["lost"];
    await click(button("Unblock Luca Barolo"));
    await settle();
    await click([...section("Blocked people").querySelectorAll('[role="group"] button')].find((b) => b.textContent === "Unblock")!);
    await settle();
    expect(section("Blocked people").querySelector('li [role="alert"]')).not.toBeNull();

    await typeIn("Blocked people", "renee");
    expect(section("Blocked people").querySelector('li [role="alert"]')).toBeNull();
    expect(section("Blocked people").querySelector('[role="alert"]')?.textContent).toContain("we don’t know if this was saved");

    // Inline clear button clears search and returns focus to the input.
    const clearBtn = section("Blocked people").querySelector<HTMLButtonElement>('button[aria-label="Clear blocked people search"]')!;
    expect(clearBtn.className).toContain("min-h-11");
    await click(clearBtn);
    expect(searchIn("Blocked people")!.value).toBe("");
    expect(document.activeElement).toBe(searchIn("Blocked people"));
    expect(rows("Blocked people")).toHaveLength(2);
  });

  it("filters reports by status and folded text, and filters decisions by text", async () => {
    const secondPost = { kind: "post" as const, id: uuid(751) };
    server.safety.put({ ...secondPost, writer: member(ana), text: "Second post" });
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: "Café argument" });
    await run(server.safety, bo, { kind: "report", item: secondPost, reason: "spam", note: "Promo spam" });
    await decide(post, { action: "warn", rule: "hate" });
    await decide(post, { action: "hide", rule: "hate" });

    await open();
    expect([...selectIn("Your reports")!.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "All reports (2)",
      "Waiting for a moderator (1)",
      "Closed (1)",
    ]);

    await chooseSelect("Your reports", "closed");
    expect(rows("Your reports")).toEqual([expect.stringContaining("Café argument")]);

    await typeIn("Your reports", "promo");
    expect(rows("Your reports")).toHaveLength(0);
    expect(section("Your reports").textContent).toContain("No loaded report matches these filters.");
    await click(button("Clear filters"));
    expect(document.activeElement).toBe(searchIn("Your reports"));
    expect(rows("Your reports")).toHaveLength(2);

    // Folded search matches Café argument with ASCII "cafe".
    await typeIn("Your reports", "cafe");
    expect(rows("Your reports")).toEqual([expect.stringContaining("Café argument")]);

    // Decisions about Ana: 2 decisions loaded -> search filters cleanly.
    await cleanup();
    server.signedIn = ana;
    await open();
    expect(rows("Decisions about you")).toHaveLength(2);
    await typeIn("Decisions about you", "warned");
    expect(rows("Decisions about you")).toEqual([expect.stringContaining("warned you")]);
  });

  it("handles pagination empty-state guidance and restores focus when unmuting collapses search", async () => {
    for (let n = 10; n < 62; n += 1) {
      server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `user_${n}`, displayName: `Member ${n}` });
    }
    await run(server.safety, bo, ...Array.from({ length: 52 }, (_, i) => ({ kind: "mute" as const, memberId: member(uuid(10 + i)) })));
    await open();

    // Member 10 is on page 2 (oldest), so searching for it on page 1 shows pagination hint.
    await typeIn("Muted people", "user_10");
    expect(rows("Muted people")).toHaveLength(0);
    expect(section("Muted people").textContent).toContain("Show earlier mutes");

    // Loading earlier mutes brings Member 10 into view and focuses that newly-visible row.
    await click(button("Show earlier mutes"));
    await settle();
    expect(rows("Muted people")).toEqual([expect.stringContaining("Member 10")]);
    expect(document.activeElement?.textContent).toContain("Member 10");
  });

  it("clears an open unblock prompt when a refresh hides that person from the active search", async () => {
    const renee = uuid(30);
    const luca = uuid(31);
    server.safety.join({ accountId: renee, memberId: member(renee), handle: "renee_cellar", displayName: "Renée Étoile" });
    server.safety.join({ accountId: luca, memberId: member(luca), handle: "luca_barolo", displayName: "Luca Barolo" });
    await run(server.safety, bo, { kind: "block", memberId: member(renee) }, { kind: "block", memberId: member(luca) });
    await open();

    await typeIn("Blocked people", "etoile");
    await click(button("Unblock Renée Étoile"));
    await settle();
    expect(section("Blocked people").querySelector('[role="group"]')).not.toBeNull();

    // Person's name can no longer be shown while away; refresh hides them from "etoile" and clears the confirmation prompt.
    server.safety.profiles.get(member(renee))!.consentWithdrawn = true;
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(rows("Blocked people")).toHaveLength(0);
    expect(section("Blocked people").querySelector('[role="group"]')).toBeNull();

    // Clearing the search must NOT unexpectedly reopen the old confirmation prompt.
    await click(button("Clear search"));
    expect(rows("Blocked people")).toHaveLength(2);
    expect(section("Blocked people").querySelector('[role="group"]')).toBeNull();
  });

  it("does not overwrite newer status when a late relation check finishes after the person was already removed", async () => {
    const p1 = uuid(32);
    const p2 = uuid(33);
    server.safety.join({ accountId: p1, memberId: member(p1), handle: "h32", displayName: "Person 32" });
    server.safety.join({ accountId: p2, memberId: member(p2), handle: "h33", displayName: "Person 33" });
    await run(server.safety, bo, { kind: "block", memberId: member(p1) }, { kind: "block", memberId: member(p2) });
    await open();

    await click(button("Unblock Person 33"));
    await settle();
    server.next = ["saved but lost"];
    await click([...section("Blocked people").querySelectorAll('[role="group"] button')].find((b) => b.textContent === "Unblock")!);
    await settle();

    const lateRelation = Promise.withResolvers<undefined>();
    server.nextRead = [lateRelation.promise];
    await click(button("Keep the block"));
    await settle();

    // Person 33 disappears via refresh before the relation check returns, then Person 32 is unblocked cleanly.
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(rows("Blocked people")).toEqual([expect.stringContaining("Person 32")]);

    await click(button("Unblock Person 32"));
    await settle();
    await click([...section("Blocked people").querySelectorAll('[role="group"] button')].find((b) => b.textContent === "Unblock")!);
    await settle();
    expect(section("Blocked people").querySelector('[role="status"]')?.textContent).toBe("Your block has ended.");

    await act(async () => lateRelation.resolve(undefined));
    await settle();
    expect(section("Blocked people").querySelector('[role="status"]')?.textContent).toBe("Your block has ended.");
  });

  it("points empty-search guidance to Try again rather than Show earlier after a failed full refresh", async () => {
    for (let n = 10; n < 62; n += 1) {
      server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `m_${n}`, displayName: `Muted ${n}` });
    }
    await run(server.safety, bo, ...Array.from({ length: 52 }, (_, i) => ({ kind: "mute" as const, memberId: member(uuid(10 + i)) })));
    await open();

    // Fail the full refresh for Muted people (standing, blocks, mutes).
    server.nextRead = [undefined, undefined, new Response("<html>", { status: 502 })];
    await act(async () => requestPilotVisibilityCheck());
    await settle();

    await typeIn("Muted people", "m_10");
    expect(rows("Muted people")).toHaveLength(0);
    expect(section("Muted people").textContent).toContain("Try again below to refresh");
    expect(section("Muted people").textContent).not.toContain("Show earlier mutes");
  });
});
