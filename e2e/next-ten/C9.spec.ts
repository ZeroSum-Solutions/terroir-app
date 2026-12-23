import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keyCheck, keyFill, island } from "./harness";
import { appended, totalPackages } from "./ledger";
import { choose, review, noPrivateBrowserStorage } from "./receiving";
for (const matrix of MATRIX) test(`C9 retained delivery differences only accepted stock @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C9", matrix, async c => {
    const input = c.input("C9"), before = c.bound.before;
    expect(input.rows.some(r => r.accepted === 0) && input.rows.some(r => r.excluded > 0)).toBe(true);
    expect(new Set(input.rows.map(r => r.disposition)).size).toBeGreaterThan(1);
    await island(page, "Paste a delivery list"); await keyFill(page.getByRole("textbox", { name: "Delivery list", exact: true }), input.csv);
    await keyCheck(page.getByLabel("The numbers in this list count single containers, not cases.", { exact: true }));
    await keyActivate(page.getByRole("button", { name: "Load the list", exact: true }));
    await c.reload(); await island(page, "Paste a delivery list");
    expect(await page.getByRole("textbox", { name: "Delivery list", exact: true }).inputValue() === input.csv).toBe(true);
    let lost = false;
    for (const row of input.rows) {
      await keyActivate(page.getByRole("button", { name: `Review row ${row.ordinal} against approved products`, exact: true }));
      await choose(c, row.search, row.packageId); await review(c, row);
      const start = c.writes.length;
      if (row.accepted > 0 && !lost) {
        await c.lostAck("/api/pilot/receiving", () => keyActivate(page.locator("[data-pilot-receiving-confirm]")), async () => {
          await expect(page.getByRole("button", { name: "Retry saved receipt", exact: true })).toBeVisible();
          await keyActivate(page.getByRole("button", { name: "Retry saved receipt", exact: true }));
          await expect(page.getByRole("heading", { name: "Recorded", exact: true })).toBeVisible();
        }); lost = true;
      } else {
        await keyActivate(page.locator("[data-pilot-receiving-confirm]"));
        if (row.accepted > 0) await expect(page.getByRole("heading", { name: "Recorded", exact: true })).toBeVisible();
        else { await expect(page.getByText("Zero accepted. No receipt or stock operation.", { exact: true })).toBeVisible(); expect(c.writes.length).toBe(start); }
      }
      if (row.accepted > 0) await keyActivate(page.getByRole("button", { name: "Receive another", exact: true }));
    }
    const after = await c.read(), receipts = appended(before.receipts, after.receipts);
    expect(receipts.length).toBe(input.rows.filter(r => r.accepted > 0).length);
    expect(totalPackages(after) - totalPackages(before)).toBe(input.rows.reduce((n, r) => n + r.accepted, 0));
    expect(receipts.reduce((n, r) => n + r.packages, 0)).toBe(input.rows.reduce((n, r) => n + r.accepted, 0));
    for (const packageId of new Set(input.rows.map(r => r.packageId))) expect(receipts.filter(r => r.packageId === packageId).reduce((n, r) => n + r.packages, 0)).toBe(input.rows.filter(r => r.packageId === packageId).reduce((n, r) => n + r.accepted, 0));
    expect(after.events.length).toBe(before.events.length);
    await noPrivateBrowserStorage(c);
    await c.reload(); await island(page, "Paste a delivery list");
    expect((await page.locator("body").innerText()).includes(`${input.rows.filter(r => r.accepted > 0).length} recorded`)).toBe(true);
  });
});
