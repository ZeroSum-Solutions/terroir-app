import type { Locator } from "@playwright/test";
import { expect } from "./two-people";

/** An entry of a wine's story as a reader sees it: marked as new or not, its kind, and who says so. */
export type Told = { isNew?: boolean; kind: string; by: string };

/** The story holds exactly these entries. Each shows its own day, and they stand from new to old. */
export async function expectStory(story: Locator, told: Told[]): Promise<void> {
  const entries = story.getByRole("listitem");
  await expect(entries).toHaveText(told.map(({ isNew, kind, by }) => new RegExp(`^${isNew ? "New\\s+" : ""}[A-Z][a-z]+ \\d{1,2}, \\d{4}\\s+${kind}\\s+${by}\\s`)), { useInnerText: true });
  const dates = await entries.locator("time").evaluateAll((all) => (all as HTMLTimeElement[]).map(({ dateTime, innerText }) => ({
    dateTime, shown: innerText, day: new Date(dateTime).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }),
  })));
  expect(dates.map(({ shown }) => shown)).toEqual(dates.map(({ day }) => day));
  expect(new Set(dates.map(({ dateTime }) => dateTime)).size, "a date on each, and no two at once").toBe(told.length);
  const moments = dates.map(({ dateTime }) => Date.parse(dateTime));
  expect(moments).toEqual(moments.toSorted((one, next) => next - one));
}
