import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { finishCommands, undoCommand, type Claim, type OwnBottle } from "@/domains/pilot/bottles/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, ana, bo, CELLAR, HOME, pretendBottles, RACK, settle, TINTO, uuid } from "./bottles-test-helpers";
import { claimDateWords } from "./history-words";

const GIFT: Claim = { kind: "gift", when: "2019-05", words: "From a cousin", source: "memory", confidence: "sure" };
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(bottleId: string | null = bottle) {
  const page = await mount(<BottleHistory bottleId={bottleId} />);
  await settle();
  return page;
}
const text = () => document.body.textContent ?? "";
const lines = () => [...document.querySelectorAll<HTMLElement>("ol > li")];
const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
const button = (words: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === words);
const press = async (words: string) => { await click(button(words)!); await settle(); };
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
async function look(): Promise<OwnBottle> {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.bottle;
}
const pour = async (amountMl: number) => {
  const { state } = await look();
  return server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: state.version, remainingMl: state.remainingMl, amountMl });
};
const tell = (claim = GIFT) => server.run(ana, { kind: "add_claim", bottleId: bottle, claim });

describe("one bottle's history", () => {
  it("shows added, moved, placed, opened and finished in order, each with its source", async () => {
    server.bottles.move(bottle, CELLAR);
    server.bottles.put(bottle, RACK);
    for (const command of finishCommands(await look(), { kind: "waste", reason: "corked" })) await server.run(ana, command);
    await tell();
    const page = await open();
    expect(page.querySelector("h1")?.textContent).toBe("Tinto");
    expect(page.querySelector("header")?.textContent).toBe("TintoCasa Verde, 2016Finished, 750 mlHome, BasementOnly you can see this.");
    expect(titles()).toEqual(["Received as a gift", "Added to your collection", "Moved to Home, Basement", "Put in Hall rack", "Opened", "Left Hall rack", "Threw away 750 ml", "Finished"]);
    expect(lines().map((line) => line.querySelector("[data-source]")?.textContent)).toEqual([
      "What you said", "Recorded when it was added", "Recorded by Terroir", "From your storage map", "Recorded by Terroir", "From your storage map", "Recorded by Terroir", "Recorded by Terroir",
    ]);
    expect(lines()[3].textContent).toContain("Row 2, column 4.");
    expect(lines()[5].textContent).toContain("The bottle was opened.");
    expect(lines()[6].textContent).toContain("Reason: Corked");
  });

  it("makes what the owner said look different from what was recorded, with its own date, source and confidence", async () => {
    await tell({ ...GIFT, source: "seller", confidence: "unsure" });
    await open();
    const [said, added] = lines();
    expect(said.className).not.toBe(added.className);
    expect([said.querySelector("time"), added.querySelector("time")?.dateTime]).toEqual([null, "2025-05-01T12:00:00.000000Z"]);
    expect(said.textContent).toContain(claimDateWords("2019-05"));
    expect(said.textContent).toContain("From a cousin");
    expect(said.textContent).toContain("How you know: The seller said so. Not sure.");
  });

  it("keeps what was undone, corrected or taken back in sight, and says so", async () => {
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "argon" });
    await pour(150);
    const page = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    const undo = page.ok ? undoCommand(page.value.bottle, page.value.rows[2]) : null;
    await server.run(ana, undo!);
    const first = await tell();
    const second = await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId: first.entryId, claim: { ...GIFT, when: null, words: null } });
    await server.run(ana, { kind: "take_back_claim", bottleId: bottle, entryId: second.entryId });
    await open();
    expect(titles()).toEqual(["Received as a gift", "Added to your collection", "Opened", "Poured 150 ml", "Put back 150 ml"]);
    expect(lines().map((line) => line.dataset.over ?? null)).toEqual(["true", null, null, "true", null]);
    const [said, , opened, poured, back] = lines().map((line) => line.textContent);
    expect(said).toContain("Date not known");
    expect(said).toContain("You took this back");
    expect(said).toMatch(/What you said before[^]*2019[^]*From a cousin/);
    expect([opened, poured, back].join()).toMatch(/Kept with argon[^]*This was undone later[^]*An earlier line was undone\. 750 ml were left/);
  });

  it("says where the bottle is now, and nothing about a place when it is gone", async () => {
    server.bottles.put(bottle, RACK);
    const page = await open();
    expect(page.querySelector("header")?.textContent).toContain("Sealed, 750 mlHome: Hall rack, Row 2, column 4");
    server.bottles.retire(bottle);
    await comeBack();
    expect(page.querySelector("header")?.textContent).toContain("Sealed, 750 ml. No longer in your collection.Only");
  });
});

describe("a long history", () => {
  beforeEach(async () => {
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    for (let count = 0; count < 100; count += 1) await pour(1);
  });

  it("reads further when asked, goes on at the first new line, and keeps all of it on a return to the tab", async () => {
    await open();
    expect(lines()).toHaveLength(100);
    await press("Show later lines");
    expect(lines()).toHaveLength(102);
    expect(document.activeElement).toBe(lines()[100]);
    expect(button("Show later lines")).toBeUndefined();
    await pour(1);
    await comeBack();
    expect(lines()).toHaveLength(103);
  });

  it("shows a claim once when it was changed on another device between two pages", async () => {
    const { entryId } = await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: { ...GIFT, when: null } });
    await open();
    expect(titles()[0]).toBe("Received as a gift");
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: new Date(server.clock.time).toISOString().slice(0, 10), kind: "bought" } });
    await press("Show later lines");
    expect(titles().filter((title) => title === "Received as a gift" || title === "Bought")).toEqual(["Bought"]);
  });

  it("keeps the lines that are there when the next ones don't come", async () => {
    await open();
    server.next = ["lost"];
    await press("Show later lines");
    expect(lines()).toHaveLength(100);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    await press("Try again");
    expect(lines()).toHaveLength(102);
  });
});

describe("when there is nothing to show", () => {
  it.each([null, "", "not-an-id"])("asks for a bottle when the address names none (%s), and reads nothing", async (bottleId) => {
    const page = await open(bottleId);
    expect(text()).toContain("Choose a bottle from your collection");
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/pilot/collection");
    expect(server.reads).toEqual([]);
  });

  it("says the same for somebody else's bottle and one that doesn't exist", async () => {
    const [theirs] = server.bottles.add(actorOf(bo), { ...TINTO, place: HOME });
    const seen = [];
    for (const [index, id] of [theirs, uuid(999)].entries()) {
      await open(id);
      seen[index] = text();
      await cleanup();
    }
    expect(seen[0]).toContain("We can't find this bottle in your collection.");
    expect(seen[1]).toBe(seen[0]);
  });

  it("sends a visitor to sign in and back to this bottle", async () => {
    server.signedIn = null;
    const page = await open();
    expect(page.querySelector("a")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/bottles?id=${bottle}`)}`);
    expect(server.reads).toEqual([]);
  });

  it("says when this part isn't ready, and offers no second try that can't help", async () => {
    server.next = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    await open();
    expect(text()).toContain("This part of Terroir is not ready yet.");
    expect(button("Try again")).toBeUndefined();
  });

  it("never shows an answer that was made for another account, or one it can't read", async () => {
    const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    const body = answer.ok ? answer.value : null;
    for (const wrong of [{ version: 1, accountId: bo, view: "bottle", body }, { version: 1, accountId: ana, view: "bottle", body: { ...body, rows: [{ kind: "sold" }] } }]) {
      server.next = [Response.json(wrong), Response.json(wrong), Response.json(wrong)];
      await open();
      expect(text()).not.toContain("Tinto");
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
      await cleanup();
    }
  });

  it("starts over for the next person on the same device", async () => {
    await open();
    expect(text()).toContain("Tinto");
    server.signedIn = bo;
    await comeBack();
    await settle();
    expect(text()).not.toContain("Tinto");
    expect(text()).toContain("We can't find this bottle in your collection.");
  });
});
