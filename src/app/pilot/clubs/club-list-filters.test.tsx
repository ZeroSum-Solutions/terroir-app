import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { click, mount } from "@/test/render";

import { ClubScreen } from "./club/club-screen";
import { ClubsHome } from "./clubs-home";
import { ana, bo, button, cy, goTo, member, press, section, settle } from "./clubs-test-helpers";
import { eachTastingTest, HOUR } from "./event/event-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTastingTest();

const openHome = async () => { goTo("/pilot/clubs"); await mount(<ClubsHome />); await settle(); };
const openClub = async (clubId: string) => { goTo(`/pilot/clubs/club?id=${clubId}`); await mount(<ClubScreen />); await settle(); };
const rowsOf = (title: string) => [...section(title)!.querySelectorAll("li")].map((li) => li.textContent ?? "");
const searchIn = (title: string) => section(title)!.querySelector<HTMLInputElement>('input[type="search"]');
const selectByLabel = (title: string, labelText: string) => {
  const label = [...section(title)!.querySelectorAll("label")].find((item) => item.textContent === labelText);
  return label ? section(title)!.querySelector<HTMLSelectElement>(`#${CSS.escape(label.htmlFor)}`) : null;
};

async function typeIn(title: string, value: string) {
  await act(async () => {
    const input = searchIn(title)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSelect(title: string, labelText: string, value: string) {
  await act(async () => {
    const select = selectByLabel(title, labelText)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("ClubsHome and ClubTastings search and filters", () => {
  it("filters Your clubs by role and attention without adding an input above Find a club", async () => {
    const ownClub = await here.server.run(bo, { kind: "start_club", name: "Bo's Cellar Circle", about: "Monthly pours.", area: "Lisbon", access: "request" });
    await here.server.run(cy, { kind: "join_club", clubId: ownClub });
    const memberClub = await here.server.start("public", "Porto Pours", "Porto");
    await here.server.run(bo, { kind: "join_club", clubId: memberClub });
    const inviteClub = await here.server.start("private", "Secret Barolo", "Piedmont");
    await here.server.run(ana, { kind: "admit_person", clubId: inviteClub, memberId: member(bo), from: "none" });

    await openHome();
    // First <input> on ClubsHome must remain the Find a club search box.
    expect(document.querySelector("input")?.id).toBe("find-club-text");

    expect([...selectByLabel("Your clubs", "Filter your clubs")!.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "All clubs (3)",
      "Needs attention (1)",
      "You run this club (1)",
      "Member (1)",
      "Invited (1)",
    ]);

    await chooseSelect("Your clubs", "Filter your clubs", "attention");
    expect(rowsOf("Your clubs")).toEqual([expect.stringContaining("Bo's Cellar Circle")]);

    await chooseSelect("Your clubs", "Filter your clubs", "invited");
    expect(rowsOf("Your clubs")).toEqual([expect.stringContaining("Secret Barolo")]);
    expect(section("Your clubs")!.textContent).toContain("Showing 1 of 3 loaded clubs");

    await chooseSelect("Your clubs", "Filter your clubs", "all");
    expect(rowsOf("Your clubs")).toHaveLength(3);
  });

  it("filters Your next tastings by time-aware seat status and searches Your past tastings without indexing cancelled seat phrases", async () => {
    vi.spyOn(Date, "now").mockImplementation(() => here.server.time.now);
    const { clubId, eventId: startedWaitEvent } = await here.tasting({ title: "Étoile Champagne", seats: 1 }, bo, cy);
    await here.server.plan(cy, { kind: "answer_event", eventId: startedWaitEvent, coming: true });
    await here.server.plan(bo, { kind: "answer_event", eventId: startedWaitEvent, coming: true });

    const { eventId: goingEvent } = await here.server.plan(ana, {
      kind: "plan_event",
      clubId,
      title: "Douro Vertical",
      about: "Old vintages.",
      area: "Ribeira",
      address: "Rua 1",
      audience: "club",
      startsLocal: "2026-12-28T19:00",
      minutes: 120,
      timeZone: "Europe/Lisbon",
      seats: 2,
      blind: false,
    });
    await here.server.plan(bo, { kind: "answer_event", eventId: goingEvent, coming: true });

    const { eventId: waitEvent } = await here.server.plan(ana, {
      kind: "plan_event",
      clubId,
      title: "Burgundy Study",
      about: "Pinot Noir.",
      area: "Chiado",
      address: "Rua 2",
      audience: "club",
      startsLocal: "2026-12-29T19:00",
      minutes: 120,
      timeZone: "Europe/Lisbon",
      seats: 1,
      blind: false,
    });
    await here.server.plan(cy, { kind: "answer_event", eventId: waitEvent, coming: true });
    await here.server.plan(bo, { kind: "answer_event", eventId: waitEvent, coming: true });

    const { eventId: cancelledEvent } = await here.server.plan(ana, {
      kind: "plan_event",
      clubId,
      title: "Cancelled Sherry",
      about: "Cancelled.",
      area: "Jerez",
      address: "Rua 3",
      audience: "club",
      startsLocal: "2026-12-28T12:00",
      minutes: 120,
      timeZone: "Europe/Lisbon",
      seats: 2,
      blind: false,
    });
    await here.server.plan(bo, { kind: "answer_event", eventId: cancelledEvent, coming: true });
    await here.server.plan(ana, { kind: "cancel_event", eventId: cancelledEvent });

    // Move clock 30 minutes past Étoile Champagne's start (still running, so it stays in Your next tastings, but Bo is no longer waiting).
    here.server.time.now = Date.parse("2026-12-27T19:30:00Z");

    await openHome();
    expect([...selectByLabel("Your next tastings", "Filter next tastings")!.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "All tastings (4)",
      "You have a seat (1)",
      "Waiting for a seat (1)",
      "Didn’t get a seat (1)",
      "Cancelled (1)",
    ]);

    await chooseSelect("Your next tastings", "Filter next tastings", "waiting");
    expect(rowsOf("Your next tastings")).toEqual([expect.stringContaining("Burgundy Study")]);

    await chooseSelect("Your next tastings", "Filter next tastings", "missed");
    expect(rowsOf("Your next tastings")).toEqual([expect.stringContaining("Étoile Champagne")]);

    // Move clock past all tastings so they appear in Your past tastings.
    here.server.time.now += 96 * HOUR;
    await press("Show past tastings");
    expect(rowsOf("Your past tastings")).toHaveLength(4);

    // Searching "you had a seat" must NOT match the cancelled tasting whose seat note is hidden.
    await typeIn("Your past tastings", "you had a seat");
    expect(rowsOf("Your past tastings")).toEqual([expect.stringContaining("Douro Vertical")]);

    // Folded search matches Étoile Champagne with ASCII "etoile".
    await typeIn("Your past tastings", "etoile");
    expect(rowsOf("Your past tastings")).toEqual([expect.stringContaining("Étoile Champagne")]);

    const clearBtn = section("Your past tastings")!.querySelector<HTMLButtonElement>('button[aria-label="Clear past tastings search"]')!;
    expect(clearBtn.className).toContain("min-h-11");
    await click(clearBtn);
    expect(searchIn("Your past tastings")!.value).toBe("");
    expect(document.activeElement).toBe(searchIn("Your past tastings"));
    expect(rowsOf("Your past tastings")).toHaveLength(4);
  });

  it("filters club Tastings by folded text and Planned vs Cancelled status", async () => {
    const { clubId, eventId: cancelledId } = await here.tasting({ title: "Côte-Rôtie Night" }, bo);
    await here.server.plan(ana, { kind: "cancel_event", eventId: cancelledId });
    await here.server.plan(ana, {
      kind: "plan_event",
      clubId,
      title: "Barolo Blind",
      about: "Six bottles.",
      area: "Centro",
      address: "Rua 2",
      audience: "club",
      startsLocal: "2026-12-28T19:00",
      minutes: 120,
      timeZone: "Europe/Lisbon",
      seats: null,
      blind: true,
    });

    await openClub(clubId);
    expect([...selectByLabel("Tastings", "Filter tastings")!.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "All tastings (2)",
      "Planned (1)",
      "Cancelled (1)",
    ]);

    await chooseSelect("Tastings", "Filter tastings", "cancelled");
    expect(rowsOf("Tastings")).toEqual([expect.stringContaining("Côte-Rôtie Night")]);

    await typeIn("Tastings", "barolo");
    expect(rowsOf("Tastings")).toHaveLength(0);
    expect(section("Tastings")!.textContent).toContain("No loaded tasting matches these filters.");
    await click(button("Clear filters")!);
    expect(document.activeElement).toBe(searchIn("Tastings"));
    expect(rowsOf("Tastings")).toHaveLength(2);

    await typeIn("Tastings", "cote rotie");
    expect(rowsOf("Tastings")).toEqual([expect.stringContaining("Côte-Rôtie Night")]);
  });
});
