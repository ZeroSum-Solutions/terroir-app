import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamList, TeamMember } from "@/domains/setup/onboarding-contract";
import { BUSINESS_SCOPE_FILTER, foldTeamText } from "./team-filters";
import { TeamPanel } from "./team-panel";

vi.mock("motion/react", () => ({
  motion: {
    button: (props: Record<string, unknown>) => {
      const { children, whileTap: _tap, transition: _transition, ...dom } = props;
      return createElement("button", dom, children as ReactNode);
    },
  },
}));

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const venues: TeamList["venues"] = [
  { venueId: id(2), venueName: "Dining room" },
  { venueId: id(3), venueName: "Café Bar" },
];
const member = (patch: Partial<TeamMember> & { grantId: string }): TeamMember => ({
  email: "staff@example.test",
  role: "server",
  scope: "venue",
  venueId: id(2),
  venueName: "Dining room",
  self: false,
  disabled: false,
  grantedAt: "2026-12-20T18:42:00Z",
  ...patch,
});

const largeTeam: TeamList = {
  version: 1,
  businessId: id(1),
  venues,
  members: [
    member({ grantId: id(10), email: "owner@example.test", role: "owner", scope: "business", venueId: null, venueName: null, self: true }),
    member({ grantId: id(11), email: "manager@example.test", role: "manager", venueId: id(2), venueName: "Dining room" }),
    member({ grantId: id(12), email: "receiver@example.test", role: "receiver", venueId: id(3), venueName: "Café Bar" }),
    member({ grantId: id(13), email: "server@example.test", role: "server", venueId: id(3), venueName: "Café Bar", disabled: true }),
  ],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: true, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function renderPanel(team: TeamList = largeTeam, cleared = 0) {
  await act(async () => root.render(
    <TeamPanel
      businessName="Test Bistro"
      team={team}
      version={1}
      cleared={cleared}
      venueId={null}
      onBusy={() => undefined}
      onChanged={() => undefined}
    />,
  ));
}

const searchInput = () => container.querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Clear team search"]');
const roleChip = (labelStart: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Filter team by role"] button')]
    .find((node) => node.textContent?.startsWith(labelStart));
const venueSelect = () => [...container.querySelectorAll("label")]
  .find((node) => node.textContent === "Venue scope")
  ?.parentElement?.querySelector<HTMLSelectElement>("select");
const clearFiltersButton = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Clear filters");
const shownEmails = () => [...container.querySelectorAll("section ul li p.font-medium")].map((node) => node.textContent);

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("team directory search, role chips, and venue scope filters", () => {
  it("hides filters for small teams under four members", async () => {
    await renderPanel({ ...largeTeam, members: largeTeam.members.slice(0, 3) });
    expect(searchInput()).toBeNull();
    expect(container.querySelector('[aria-label="Filter team by role"]')).toBeNull();
    expect(shownEmails()).toHaveLength(3);
  });

  it("filters by search (folding Latin diacritics), role chips, and venue scope with cross-filtered counts", async () => {
    await renderPanel();
    const live = container.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    expect(roleChip("All")!.textContent).toBe("All (4)");
    expect(roleChip("Owner")!.textContent).toBe("Owner (1)");
    expect(roleChip("Manager")!.textContent).toBe("Manager (1)");
    expect(roleChip("Receiving and counts")!.textContent).toBe("Receiving and counts (1)");
    expect(roleChip("Server")!.textContent).toBe("Server (1)");
    expect(roleChip("Custom access")).toBeUndefined();
    expect(roleChip("All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(roleChip("Server")!.querySelector('svg[aria-hidden="true"]')).toBeNull();

    await typeSearch("cafe");
    expect(shownEmails()).toEqual(["receiver@example.test", "server@example.test"]);
    expect(live.textContent).toBe("Showing 2 of 4 access entries");
    expect(roleChip("All")!.textContent).toBe("All (2)");
    expect(roleChip("Server")!.textContent).toBe("Server (1)");
    expect(roleChip("Owner")!.textContent).toBe("Owner (0)");

    await act(async () => roleChip("Server")!.click());
    expect(shownEmails()).toEqual(["server@example.test"]);
    expect(clearFiltersButton()).toBeDefined();

    await act(async () => {
      const select = venueSelect()!;
      select.value = BUSINESS_SCOPE_FILTER;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(shownEmails()).toEqual([]);
    expect(live.textContent).toBe("No access entry matches these filters.");

    await act(async () => clearFiltersButton()!.click());
    expect(shownEmails()).toHaveLength(4);
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
  });

  it("clears search via the 44px inline button and restores focus to heading when a shrunken list collapses filters", async () => {
    await renderPanel();
    await typeSearch("manager");
    const clear = clearSearchButton()!;
    expect(clear.className).toContain("size-11");
    expect(clear.closest("label")).toBeNull();

    await act(async () => clear.click());
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());

    // Filter active, then team shrinks below 4 members; clearing via All chip hides controls and focuses heading.
    await act(async () => roleChip("Owner")!.click());
    await renderPanel({ ...largeTeam, members: largeTeam.members.slice(0, 2) });
    roleChip("All")!.focus();
    await act(async () => roleChip("All")!.click());
    expect(searchInput()).toBeNull();
    expect(document.activeElement).toBe(container.querySelector("#team-list"));

    // Deleting the last search character when below 4 members also moves focus to the heading.
    await renderPanel();
    await typeSearch("owner");
    await renderPanel({ ...largeTeam, members: largeTeam.members.slice(0, 2) });
    searchInput()!.focus();
    await typeSearch("");
    expect(searchInput()).toBeNull();
    expect(document.activeElement).toBe(container.querySelector("#team-list"));
  });

  it("resets filters on shared-device clear, matches NFC/NFD equivalents, and preserves distinct non-Latin marks", async () => {
    expect(foldTeamText("Café Bar")).toBe("cafe bar");
    expect(foldTeamText("ガーデン".normalize("NFD"))).toBe(foldTeamText("ガーデン"));
    expect(foldTeamText("किला")).not.toBe(foldTeamText("काला"));
    expect(foldTeamText("ガ")).not.toBe(foldTeamText("カ"));

    await renderPanel(largeTeam, 0);
    await typeSearch("owner");
    expect(shownEmails()).toEqual(["owner@example.test (you)"]);

    await renderPanel(largeTeam, 1);
    expect(searchInput()!.value).toBe("");
    expect(shownEmails()).toHaveLength(4);
  });
});
