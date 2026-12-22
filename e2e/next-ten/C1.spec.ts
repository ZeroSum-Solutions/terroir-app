import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keySelect } from "./harness";
import { exceptionCounts } from "./ledger";
for (const matrix of MATRIX) test(`C1 scoped exception evidence @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C1", matrix, async c => {
    const expected = exceptionCounts(c.bound.before);
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) expect(expected[key], `Actual fixture must exercise ${key}`).toBeGreaterThan(0);
    await keyActivate(page.getByRole("button", { name: "Open sales records", exact: true }));
    const panel = page.getByRole("region", { name: "Sales and pours" });
    for (const [filter, count] of Object.entries(expected)) {
      await keySelect(panel.getByLabel("Show sales and pours"), filter);
      await expect(panel.locator("article[data-classification]")).toHaveCount(count);
      if (filter === "reversed_links") {
        await expect(panel.getByText(/doesn’t mean the sale was voided/).first()).toBeVisible();
        for (const summary of await panel.locator("summary").all()) await keyActivate(summary);
        expect(await panel.innerText()).toContain("Link ");
      }
      if (filter === "ambiguous_revisions") await expect(panel.getByText(/cannot be established/).first()).toBeVisible();
    }
    await keyActivate(panel.getByRole("button", { name: "Clear filters" }));
    const ids = c.bound.before.observations.map(o => o.id);
    const text = await panel.innerText(); expect(ids.every(id => text.includes(`ref ${id.slice(-6)}`)), "Every original sale stays visible by its short ref").toBe(true);
    await c.reload(); await keyActivate(page.getByRole("button", { name: "Open sales records", exact: true }));
    await expect(page.getByLabel("Show sales and pours")).toHaveValue("all");
    await c.readonly(await c.read());
  });
});
