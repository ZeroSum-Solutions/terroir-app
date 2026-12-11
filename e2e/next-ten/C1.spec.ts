import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keySelect } from "./harness";
import { exceptionCounts } from "./ledger";
for (const matrix of MATRIX) test(`C1 scoped exception evidence @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C1", matrix, async c => {
    const expected = exceptionCounts(c.bound.before);
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) expect(expected[key], `Actual fixture must exercise ${key}`).toBeGreaterThan(0);
    await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
    const panel = page.getByRole("region", { name: "Reconciliation exceptions" });
    for (const [filter, count] of Object.entries(expected)) {
      await keySelect(panel.getByLabel("Evidence filter"), filter);
      await expect(panel.locator("article[data-classification]")).toHaveCount(count);
      if (filter === "reversed_links") {
        await expect(panel.getByText(/does not infer a commercial void/).first()).toBeVisible();
        for (const summary of await panel.locator("summary").all()) await keyActivate(summary);
        expect(await panel.innerText()).toContain("Link ");
      }
      if (filter === "ambiguous_revisions") await expect(panel.getByText(/cannot be established/).first()).toBeVisible();
    }
    await keyActivate(panel.getByRole("button", { name: "Clear filters" }));
    const ids = c.bound.before.observations.map(o => o.id);
    const text = await panel.innerText(); expect(ids.every(id => text.includes(id)), "All original observation identities remain inspectable").toBe(true);
    await c.reload(); await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
    await expect(page.getByLabel("Evidence filter")).toHaveValue("all");
    await c.readonly(await c.read());
  });
});
