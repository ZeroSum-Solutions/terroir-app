import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLAIM_WORDS_MAX, type Claim, type HistoryEntry } from "@/domains/pilot/bottles/port";
import { cleanup, click, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, ana, pretendBottles, settle, TINTO } from "./bottles-test-helpers";
import { checkClaim } from "./claim-check";

const GIFT: Claim = { kind: "gift", when: "2019-05", words: "From a cousin", source: "memory", confidence: "sure" };
let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(async () => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const open = async () => { await mount(<BottleHistory bottleId={bottle} />); await settle(); };
const button = (words: string) => [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent ?? "").startsWith(words));
const press = async (words: string) => { await click(button(words)!); await settle(); };
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
const field = (name: string) => document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`form [name="${name}"]`)!;
async function fill(values: Record<string, string>) {
  await act(async () => {
    for (const [name, value] of Object.entries(values)) {
      const target = field(name);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")!.set!.call(target, value);
      target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    }
  });
}
async function claims() {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
  return answer.ok ? answer.value.rows.filter((entry): entry is Extract<HistoryEntry, { kind: "claim" }> => entry.kind === "claim") : [];
}
const VALID = { kind: "bought", year: "2019", month: "05", source: "paper", confidence: "likely" };

describe("adding what the owner knows", () => {
  it("starts empty, saves what was chosen, and goes on at the new line", async () => {
    await open();
    await press("Add what you know");
    expect(document.activeElement?.textContent).toBe("What do you know of its past?");
    for (const name of ["kind", "year", "month", "day", "words", "source", "confidence"]) expect(field(name).value, name).toBe("");
    await fill({ ...VALID, words: "  A small\tshop " });
    await press("Save");
    expect(await claims()).toMatchObject([{ said: { kind: "bought", when: "2019-05", words: "A small shop", source: "paper", confidence: "likely" } }]);
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Saved.");
    expect(document.activeElement?.querySelector("h3")?.textContent).toBe("Bought");
  });

  it("says what is missing beside each field, goes to the first one, and sends nothing", async () => {
    await open();
    await press("Add what you know");
    await press("Save");
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(field("kind"));
    for (const name of ["kind", "source", "confidence"]) {
      const words = document.getElementById(field(name).getAttribute("aria-describedby") ?? "")?.textContent;
      expect([field(name).getAttribute("aria-invalid"), words]).toEqual(["true", expect.stringMatching(/^Choose /)]);
    }
  });

  it("sends the same request again after a lost answer, so it is saved once, and a second press sends nothing", async () => {
    await open();
    await press("Add what you know");
    await fill(VALID);
    server.nextSent = ["saved but lost"];
    await click(button("Save")!);
    await settle();
    expect(alerts()).toEqual(["We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice."]);
    await act(async () => { button("Send again")!.click(); button("Send again")?.click(); });
    await settle();
    expect(server.sent.map(({ operationKey }) => operationKey)).toEqual([server.sent[0].operationKey, server.sent[0].operationKey]);
    expect(await claims()).toHaveLength(1);
    expect(document.querySelector("form")).toBeNull();
  });

  it("keeps the request through a refusal that came after a lost answer, so it is still saved once", async () => {
    await open();
    await press("Add what you know");
    await fill(VALID);
    server.nextSent = ["saved but lost", Response.json({ code: "BOTTLES_NOT_FOUND", message: "x" }, { status: 404 })];
    await press("Save");
    await press("Send again");
    await press("Save");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect([server.sent.length, (await claims()).length]).toEqual([3, 1]);
  });

  it("counts an answer about another request as no answer", async () => {
    const other = await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT });
    await open();
    await press("Add what you know");
    await fill(VALID);
    server.nextSent = [Response.json(other)];
    await press("Save");
    expect(button("Send again")).toBeDefined();
  });

  it("keeps what was typed after a refusal, and shows the plain words of it", async () => {
    await open();
    await press("Add what you know");
    await fill({ ...VALID, words: "Kept" });
    server.nextSent = [Response.json({ code: "BOTTLES_CLAIMS_FULL", message: "x" }, { status: 409 })];
    await press("Save");
    expect(alerts()).toEqual(["This bottle can't hold more notes about its past. Nothing was saved."]);
    expect(field("words").value).toBe("Kept");
  });

  it("closes without saving", async () => {
    await open();
    await press("Add what you know");
    await fill(VALID);
    await press("Cancel");
    expect([document.querySelector("form"), server.sent.length]).toEqual([null, 0]);
    expect(document.activeElement).toBe(button("Add what you know"));
  });
});

describe("changing and taking back", () => {
  beforeEach(async () => { await server.run(ana, { kind: "add_claim", bottleId: bottle, claim: GIFT }); });

  it("changes a line from what it says now, and keeps the old words under it", async () => {
    await open();
    await press("Change: Received as a gift");
    expect(["kind", "year", "month", "day", "words", "source", "confidence"].map((name) => field(name).value)).toEqual(["gift", "2019", "05", "", "From a cousin", "memory", "sure"]);
    expect(button("Change")).toBeUndefined();
    await fill({ year: "2018", month: "" });
    await press("Save");
    expect(await claims()).toMatchObject([{ said: { ...GIFT, when: "2018" }, earlier: [{ said: GIFT }] }]);
    expect(document.activeElement?.textContent).toContain("What you said before");
  });

  it("says when somebody was first, keeps what was typed, and shows the line as it is now", async () => {
    await open();
    await press("Change: Received as a gift");
    const [{ entryId }] = await claims();
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, words: "Changed on the phone" } });
    await fill({ words: "Changed here" });
    await press("Save");
    expect(alerts()).toEqual(["This note changed after you opened this page. Look at it again. Nothing was saved."]);
    expect(field("words").value).toBe("Changed here");
    expect(document.querySelector("ol")?.textContent).toContain("Changed on the phone");
  });

  it("asks before it takes a line back, and leaves it in the history", async () => {
    await open();
    await press("Take back: Received as a gift");
    await press("Keep it");
    expect(server.sent).toEqual([]);
    await press("Take back: Received as a gift");
    await press("Take it back");
    expect(await claims()).toMatchObject([{ said: GIFT, takenBackAt: expect.any(String) }]);
    expect(document.querySelector<HTMLElement>("ol > li")?.dataset.over).toBe("true");
    expect([button("Change"), button("Take back")]).toEqual([undefined, undefined]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("You took it back. It stays in the history.");
  });
});

describe("what the form takes", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  function check(values: Record<string, string>) {
    const form = new FormData();
    for (const [name, value] of Object.entries({ kind: "bought", source: "memory", confidence: "sure", ...values })) form.set(name, value);
    return checkClaim(form, now);
  }
  it.each<[Record<string, string>, string | null]>([
    [{}, null], [{ year: "2019" }, "2019"], [{ year: "2019", month: "05" }, "2019-05"], [{ year: "2020", month: "02", day: "29" }, "2020-02-29"], [{ year: "2026", month: "12", day: "27" }, "2026-12-27"],
  ])("takes the date %j", (values, when) => expect(check(values)).toMatchObject({ claim: { when } }));

  it.each<[Record<string, string>, string]>([
    [{ month: "05" }, "Add the year too"], [{ year: "2019", day: "05" }, "Add the month too"], [{ year: "2019", month: "02", day: "30" }, "isn’t in the calendar"],
    [{ year: "19" }, "Use a year"], [{ year: "1700", month: "01" }, "Use a year"], [{ year: "2027" }, "still to come"], [{ year: "2026", month: "12", day: "28" }, "still to come"],
  ])("refuses the date %j", (values, words) => expect(check(values)).toMatchObject({ problems: { when: expect.stringContaining(words) } }));

  it("needs words only for something else, and cleans them", () => {
    expect(check({ kind: "other", words: " \t " })).toEqual({ problems: { words: "Say what happened." } });
    expect(check({ words: "Two\r\nlines\u0007 " })).toMatchObject({ claim: { words: "Two\nlines" } });
    expect(check({ words: "é".repeat(CLAIM_WORDS_MAX + 1) })).toEqual({ problems: { words: `Use at most ${CLAIM_WORDS_MAX} characters.` } });
  });
});
