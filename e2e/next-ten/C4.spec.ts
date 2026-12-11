import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keyFill, keySelect, keyCheck, island } from "./harness";
import { appended, oneOperation, parseCsv, reviewedImportMatches } from "./ledger";
for (const matrix of MATRIX) test(`C4 complete retained synthetic import @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C4", matrix, async c => {
    const input = c.input("C4"), before = c.bound.before;
    expect(new Set(input.rows.map(r => r.disposition)).size).toBe(3);
    await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
    await island(page, "Import sales evidence");
    await keyFill(page.getByLabel("Import file name", { exact: true }), input.fileName);
    await keyFill(page.getByLabel("Synthetic CSV content", { exact: true }), input.csv);
    await keyActivate(page.getByRole("button", { name: "Parse and retain file review", exact: true }));
    for (const row of input.rows) {
      if (row.ordinal > 1 && (row.ordinal - 1) % 20 === 0) await keyActivate(page.getByRole("button", { name: "Next source rows" }));
      await keySelect(page.getByLabel(`Row ${row.ordinal} disposition`, { exact: true }), row.disposition);
      if (row.disposition === "accepted") {
        await keySelect(page.getByLabel(`Row ${row.ordinal} approved package`, { exact: true }), row.packageId!);
        await keyFill(page.getByLabel(`Row ${row.ordinal} reviewed commercial ml`, { exact: true }), row.quantityMl);
      }
      await keyFill(page.getByLabel(`Row ${row.ordinal} review reason`, { exact: true }), row.reason);
    }
    await c.reload(); await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
    await island(page, "Import sales evidence");
    expect(await page.getByLabel("Synthetic CSV content", { exact: true }).inputValue() === input.csv, "Original source bytes survive reload").toBe(true);
    await keyCheck(page.getByLabel("I reviewed every import row", { exact: true }));
    await keyFill(page.getByLabel("Type IMPORT to confirm", { exact: true }), "IMPORT");
    const key = await c.lostAck("/api/pilot/pos/import", () => keyActivate(page.getByRole("button", { name: "Retain and commit reviewed batch", exact: true })), async () => {
      await expect(page.getByRole("heading", { name: "Batch confirmation uncertain", exact: true })).toBeVisible();
      await keyActivate(page.getByRole("button", { name: "Retry exact retained batch", exact: true }));
      await expect(page.getByRole("heading", { name: "Batch confirmed", exact: true })).toBeVisible();
    });
    const after = await c.read(), operation = oneOperation(before, after, key, "pos_import");
    expect(after.stockDigest === before.stockDigest, "Import has no physical stock effect").toBe(true);
    const batches = after.batches.filter(b => b.operationId === operation.id); expect(batches.length).toBe(1);
    expect(batches[0].rowCount).toBe(input.rows.length);
    const rows = after.importRows.filter(row => row.batchId === batches[0].id);
    expect(rows.length).toBe(input.rows.length);
    const sourceRows = parseCsv(input.csv);
    for (const expected of input.rows) {
      const row = rows.find(r => r.ordinal === expected.ordinal); expect(!!row).toBe(true);
      expect(reviewedImportMatches(expected, sourceRows[expected.ordinal - 1], row!, after.observations), "Exact reviewed ml and linked immutable observation must match the source row").toBe(true);
    }
    expect(appended(before.observations, after.observations).length).toBe(input.rows.filter(r => r.disposition === "accepted").length);
  });
});
