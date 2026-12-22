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
    const stock = page.locator("details").filter({ has: page.locator("summary", { hasText: "Stock by wine" }) });
    if (await stock.getAttribute("open") === null) await keyActivate(stock.locator("summary").first());
    for (const [key, row] of expected) {
      const [packageId, placeId] = key.split(":");
      const wine = stock.locator(`li[data-package-id="${packageId}"]`);
      await expect(wine).toHaveCount(1);
      await keyActivate(wine.getByRole("button", { name: /^Show places/ }));
      const place = wine.locator(`li[data-place-id="${placeId}"]`);
      await expect(place).toHaveCount(1);
      const value = async (label: string) => (await place.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd").innerText()).trim();
      expect(await value("Sealed bottles")).toBe(row.sealed === null ? "Unknown" : String(row.sealed));
      expect(await value("Not set up yet")).toBe(row.sealed === null ? "Unknown" : String(row.sealed - row.prepared));
      expect(await value("Open bottles")).toBe(`${row.open} · ${row.ml} ml left`);
      await expect(place.locator("li[data-bottle-id]")).toHaveCount(row.prepared + row.open);
      await keyActivate(wine.getByRole("button", { name: /^Hide places/ }));
    }
    await keyActivate(page.getByRole("button", { name: "Refresh stock", exact: true }));
    await expect(page.getByLabel("Availability freshness")).toContainText("Stock as of");
    await c.reload(); await expect(page.getByLabel("Availability freshness")).toContainText("Stock as of");
    await c.readonly(await c.read());
  });
});
