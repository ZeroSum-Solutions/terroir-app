import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate } from "./harness";
import { availability } from "./ledger";
for (const matrix of MATRIX) test(`C2 exact package and place availability @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C2", matrix, async c => {
    const expected = availability(c.bound.before);
    expect(expected.size).toBeGreaterThan(2);
    expect([...expected.values()].some(r => r.sealed === 0)).toBe(true);
    expect([...expected.values()].some(r => r.open > 0 && r.prepared > 0)).toBe(true);
    for (const [key, row] of expected) {
      const card = page.locator(`[data-availability-key="${key}"]`);
      await expect(card).toHaveCount(1);
      const values = await card.locator("dd").allTextContents();
      expect(values[0] === (row.sealed === null ? "Unknown" : `${row.sealed}${row.sealed === 0 ? " · observed zero" : ""}`)).toBe(true);
      expect(values.slice(1)).toEqual([String(row.prepared), row.sealed === null ? "Unknown" : String(row.sealed - row.prepared), String(row.open), `${row.ml} ml`]);
      await keyActivate(card.locator("summary"));
      const text = await card.innerText(); expect(key.split(":").every(id => text.includes(id))).toBe(true);
    }
    await keyActivate(page.getByRole("button", { name: "Refresh stock read", exact: true }));
    await expect(page.getByLabel("Availability freshness")).toContainText("Current observation");
    await c.reload(); await expect(page.locator("[data-availability-key]")).toHaveCount(expected.size);
    await c.readonly(await c.read());
  });
});
