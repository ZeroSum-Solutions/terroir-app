import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Decision, Reason, ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { ana, bo, button, member, post, pretendSafety, run, settle, uuid } from "../safety-test-helpers";
import { Desk } from "./desk";
import { deskCaseSearchText, type DeskRow } from "./desk-filters";

let address = "";
let goTo: (where: string) => void;
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    const [where, setWhere] = useState(address);
    goTo = setWhere;
    return new URLSearchParams(where);
  },
}));

const mod = uuid(3);
const club: ReportedItem = { kind: "club", id: uuid(710) };
const comment: ReportedItem = { kind: "comment", id: uuid(711) };
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  address = "";
  server = pretendSafety(mod);
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
  server.safety.moderators.add(mod);
});

afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(where = "") {
  await cleanup();
  address = where;
  const page = await mount(<Desk />);
  await settle();
  return page;
}

const report = (item: ReportedItem = post, reason: Reason = "hate", note: string | null = null) => ({
  kind: "report" as const,
  item,
  reason,
  note,
});

async function decide(decision: Decision, item: ReportedItem = post) {
  const answer = await server.safety.as(mod).read({ view: "case", item });
  if (!answer.ok) throw new Error(answer.refusal);
  await run(server.safety, mod, { kind: "decide", item, decision, note: "Reviewed.", seen: answer.value.seen });
}

const rows = () => [...document.querySelectorAll("li")].map((row) => (row.textContent ?? "").replace(/[\u2068\u2069]/g, ""));
const searchInput = () => document.querySelector<HTMLInputElement>('input[type="search"]');
const selectByLabel = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((one) => one.textContent === labelText);
  return label ? document.getElementById(label.getAttribute("for") ?? "") as HTMLSelectElement | null : null;
};

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSelect(labelText: string, value: string) {
  await act(async () => {
    const select = selectByLabel(labelText)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("deskCaseSearchText", () => {
  it("strips bidi isolates, includes visible status copy, and omits hidden-only wording on visible rows", () => {
    const base: DeskRow = {
      item: post,
      about: { memberId: member(uuid(20)), handle: "elodie_v", displayName: "Élodie Café" },
      itemState: "visible",
      reasons: [{ reason: "spam", count: 2 }],
      openReports: 2,
      firstAt: "2026-12-26T12:00:00Z",
      lastAt: "2026-12-26T12:05:00Z",
    };

    const visibleText = deskCaseSearchText(base);
    expect(visibleText).toContain("Post by Élodie Café");
    expect(visibleText).toContain("Spam or a scam, 2 times.");
    expect(visibleText).not.toContain("hidden");

    const hiddenText = deskCaseSearchText({ ...base, itemState: "hidden" });
    expect(hiddenText).toContain("It is hidden now.");

    const deletedText = deskCaseSearchText({ ...base, itemState: "deleted" });
    expect(deletedText).toContain("It has been deleted.");
  });
});

describe("moderation desk search and filters", () => {
  it("hides controls with fewer than 2 cases and only shows selects when 2+ choices exist", async () => {
    await run(server.safety, bo, report(post, "hate"));
    await open();
    expect(searchInput()).toBeNull();
    expect(selectByLabel("Item type")).toBeNull();
    expect(selectByLabel("Item status")).toBeNull();

    const secondPost: ReportedItem = { kind: "post", id: uuid(712) };
    server.safety.put({ ...secondPost, writer: member(ana), text: "Second post" });
    await run(server.safety, bo, report(secondPost, "spam"));
    await open();
    expect(searchInput()).not.toBeNull();
    expect(selectByLabel("Item type")).toBeNull();
    expect(selectByLabel("Item status")).toBeNull();
  });

  it("filters cases with folded search, cross-counted item type and status selects, and clears back to search", async () => {
    const elodie = uuid(20);
    server.safety.join({ accountId: elodie, memberId: member(elodie), handle: "elodie_v", displayName: "Élodie Café" });
    const elodieComment: ReportedItem = { ...comment };
    server.safety.put({ ...elodieComment, writer: member(elodie), text: "A reported comment" });
    server.safety.put({ ...club, writer: member(ana), text: "A reported club" });

    await run(
      server.safety,
      bo,
      report(post, "hate"),
      report(elodieComment, "spam"),
      report(club, "threat"),
    );
    await decide({ action: "hide", rule: "hate" }, post);
    await decide({ action: "dismiss" }, elodieComment);
    await decide({ action: "dismiss" }, club);
    server.safety.find(club)!.deleted = true;

    const page = await open("state=decided");
    expect(rows()).toHaveLength(3);

    const typeSelect = selectByLabel("Item type")!;
    const statusSelect = selectByLabel("Item status")!;
    expect([...typeSelect.options].map((o) => o.textContent)).toEqual([
      "All types (3)",
      "Post (1)",
      "Comment (1)",
      "Club (1)",
    ]);
    expect([...statusSelect.options].map((o) => o.textContent)).toEqual([
      "All statuses (3)",
      "Not hidden (1)",
      "Hidden (1)",
      "Deleted (1)",
    ]);

    // Accent-folded multi-term search across bidi-isolated displayName + reason.
    await typeSearch("by elodie spam");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Comment by Élodie Café");
    expect(page.textContent).toContain("Showing 1 of 3 loaded cases");
    expect([...typeSelect.options].map((o) => o.textContent)).toEqual([
      "All types (1)",
      "Post (0)",
      "Comment (1)",
      "Club (0)",
    ]);

    // Inline clear search restores all rows and returns focus to the search input.
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="Clear decided cases search"]')!);
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(searchInput());

    // Combine item type + item status filters with cross-filtered counts.
    await chooseSelect("Item status", "hidden");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Post by ana_test");
    expect([...typeSelect.options].map((o) => o.textContent)).toEqual([
      "All types (1)",
      "Post (1)",
      "Comment (0)",
      "Club (0)",
    ]);

    await chooseSelect("Item type", "club");
    expect(rows()).toHaveLength(0);
    expect(page.textContent).toContain("No loaded case matches these filters.");
    await click(button("Clear filters"));
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(searchInput());
  });

  it("resets active filters when switching between Open and Decided without stealing link focus", async () => {
    const secondPost: ReportedItem = { kind: "post", id: uuid(713) };
    server.safety.put({ ...secondPost, writer: member(ana), text: "Another post" });
    server.safety.put({ ...club, writer: member(ana), text: "A reported club" });
    await run(server.safety, bo, report(post, "hate"), report(secondPost, "threat"), report(club, "spam"));
    await decide({ action: "hide", rule: "hate" }, post);

    const page = await open("");
    await typeSearch("club");
    await chooseSelect("Item type", "club");
    expect(rows()).toHaveLength(1);

    const decidedLink = [...page.querySelectorAll("a")].find((one) => one.textContent === "Decided")!;
    decidedLink.focus();
    await act(async () => goTo("state=decided"));
    await settle();

    expect(document.activeElement).toBe(decidedLink);
    expect(searchInput()).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Post by ana_test");
  });

  it("uses later-cases pagination guidance on Open cases, focuses newly matched rows, and adapts retry copy", async () => {
    const zoe = uuid(30);
    server.safety.join({ accountId: zoe, memberId: member(zoe), handle: "zoe_cellar", displayName: "Zoé Vintner" });

    for (let n = 0; n < 55; n += 1) {
      const item: ReportedItem = { kind: "post", id: uuid(800 + n) };
      server.safety.put({ ...item, writer: n === 52 ? member(zoe) : member(ana), text: `Post ${n}` });
      server.time.now += 600_000;
      await run(server.safety, bo, report(item, n === 52 ? "impersonation" : "hate"));
    }

    const page = await open("");
    await typeSearch("zoe vintner");
    expect(rows()).toHaveLength(0);
    expect(page.textContent).toContain("No loaded case matches this search. Use “Show later cases” below to check later ones, or clear filters.");

    // Pagination failure tells moderator to retry loading later ones.
    server.nextRead = [new Response(null, { status: 502 })];
    await click(button("Show later cases"));
    await settle();
    expect(page.textContent).toContain("No loaded case matches this search. Try again below to load later ones, or clear filters.");

    // Retry succeeds and focuses the newly revealed matching row.
    server.nextRead = [];
    const retryBtn = button("Try again");
    retryBtn.focus();
    await click(retryBtn);
    await settle();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Post by Zoé Vintner");
    expect(document.activeElement?.textContent?.replace(/[\u2068\u2069]/g, "")).toContain("Post by Zoé Vintner");

    // Full refresh failure on a non-matching search points to Try again to refresh.
    await typeSearch("nobody-matches-here");
    server.nextRead = [new Response(null, { status: 502 })];
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(page.textContent).toContain("No loaded case matches this search. Try again below to refresh, or clear filters.");
  });

  it("restores focus to the search input when a refresh collapses the Item status select while focused", async () => {
    const secondPost: ReportedItem = { kind: "post", id: uuid(715) };
    server.safety.put({ ...secondPost, writer: member(ana), text: "Second post" });
    await run(server.safety, bo, report(post, "hate"), report(secondPost, "spam"));
    await decide({ action: "hide", rule: "hate" }, post);
    await decide({ action: "dismiss" }, secondPost);

    await open("state=decided");
    const statusSelect = selectByLabel("Item status")!;
    expect(statusSelect).not.toBeNull();
    statusSelect.focus();
    expect(document.activeElement).toBe(statusSelect);

    // Restoring the hidden post makes both decided cases visible, collapsing the Item status select.
    await decide({ action: "restore" }, post);
    await act(async () => requestPilotVisibilityCheck());
    await settle();

    expect(selectByLabel("Item status")).toBeNull();
    expect(document.activeElement).toBe(searchInput());
  });

  it("keeps keyboard focus on Item type when a refresh adds or removes the Item status select", async () => {
    server.safety.put({ ...club, writer: member(ana), text: "A reported club" });
    await run(server.safety, bo, report(post, "hate"), report(club, "spam"));
    await decide({ action: "dismiss" }, post);
    await decide({ action: "dismiss" }, club);

    await open("state=decided");
    const typeSelect = selectByLabel("Item type")!;
    expect(typeSelect).not.toBeNull();
    expect(selectByLabel("Item status")).toBeNull();
    typeSelect.focus();
    expect(document.activeElement).toBe(typeSelect);

    // Hiding one decided case introduces the Item status select without remounting Item type.
    await decide({ action: "hide", rule: "hate" }, post);
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(selectByLabel("Item status")).not.toBeNull();
    expect(selectByLabel("Item type")).toBe(typeSelect);
    expect(document.activeElement).toBe(typeSelect);

    // Restoring removes Item status again without remounting Item type.
    await decide({ action: "restore" }, post);
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(selectByLabel("Item status")).toBeNull();
    expect(selectByLabel("Item type")).toBe(typeSelect);
    expect(document.activeElement).toBe(typeSelect);
  });
});
