import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import type { HistoryEntry } from "@/domains/pilot/bottles/port";
import { cleanup, mount } from "@/test/render";

import styles from "./bottles.module.css";
import { GIFT, uuid } from "./bottles-test-helpers";
import { HistoryLine } from "./history-line";

afterEach(cleanup);

const css = readFileSync(join(__dirname, "bottles.module.css"), "utf8");
const at = "2025-05-01T12:00:00.000000Z";
const claim: Extract<HistoryEntry, { kind: "claim" }> = { kind: "claim", entryId: uuid(1), at, said: GIFT, takenBackAt: null, earlier: [] };
const drawn = { entryId: uuid(2), at, version: 2, amountMl: 150, remainingMl: 600, operationKey: uuid(9) };
async function line(entry: HistoryEntry) {
  await cleanup();
  await mount(<ol><HistoryLine entry={entry} onUndo={null} onChange={null} /></ol>);
  return document.querySelector("li")!;
}

it("makes what the owner said look different from what was recorded, with its own date and line breaks", async () => {
  const added = await line({ kind: "added", entryId: uuid(3), at, count: 1, place: { locationId: uuid(20), path: ["Home"] }, note: "" });
  expect([added.querySelector("time")?.dateTime, added.querySelector("[data-source]")?.textContent]).toEqual([at, "Recorded when it was added"]);
  expect(added.querySelector("p > bdi > time")?.textContent).toMatch(/May 1/);
  const said = await line({ ...claim, said: { ...GIFT, words: "Two\nlines" } });
  expect([said.querySelector("time"), said.querySelector("[data-source]")?.textContent, said.querySelector("details")]).toEqual([null, "What you said", null]);
  expect(said.textContent).toContain("May 2019");
  expect([...said.querySelectorAll("p")].find((one) => one.textContent === "Two\nlines")?.className).toContain("whitespace-pre-line");
  expect(said.className).not.toBe(added.className);
  // A corrected year is the owner's word too, with the time when they gave it.
  const vintage = { vintageKind: "year", vintageYear: 2016 } as const;
  const year = await line({ kind: "year", entryId: uuid(4), at, before: { ...vintage, vintageYear: 2015 }, after: vintage });
  expect([year.className, year.querySelector("time")?.dateTime, year.querySelector("button")]).toEqual([said.className, at, null]);
  expect(css).toMatch(/\.said \{[^}]*border-inline-start-style: dashed/);
});

it("keeps what was undone, corrected or taken back in sight, crossed out", async () => {
  const over = async (entry: HistoryEntry) => (await line(entry)).dataset.over;
  expect(await over({ kind: "pour", ...drawn, undone: true })).toBe("true");
  expect(await over({ kind: "waste", ...drawn, reason: "spilled", undone: true })).toBe("true");
  expect(await over({ kind: "take_out", entryId: uuid(2), at, version: 2, operationKey: uuid(9), reason: "sold", note: null, undone: true })).toBe("true");
  expect(await over({ kind: "pour", ...drawn, undone: false })).toBeUndefined();
  expect(await over(claim)).toBeUndefined();
  const back = await line({ ...claim, takenBackAt: at, said: { ...GIFT, when: null, words: null }, earlier: [{ entryId: uuid(4), at, said: GIFT }, { entryId: uuid(5), at, said: { ...GIFT, words: "From an aunt" } }] });
  expect(back.dataset.over).toBe("true");
  expect(back.textContent).toMatch(/Date not known[^]*You took this back[^]*What you said before[^]*2019[^]*From a cousin[^]*2019[^]*From an aunt/);
  // The owner's words stand on a line of their own, and run in their own direction. The date never decides the direction of a line.
  expect([...back.querySelectorAll("details li")].map((one) => one.className.includes("whitespace-pre-line"))).toEqual([true, true]);
  expect(css).toMatch(/\.line p, \.line li \{[^}]*unicode-bidi: plaintext/);
  expect(back.querySelector("p > bdi")?.textContent).toBe("Date not known");
  // Big enough for a finger.
  expect(back.querySelector("summary")?.className).toContain("min-h-11");
  expect(back.querySelector("h3")?.className).toContain(styles.title);
  expect(css).toMatch(/\.line\[data-over\] \.title \{[^}]*text-decoration: line-through/);
});
