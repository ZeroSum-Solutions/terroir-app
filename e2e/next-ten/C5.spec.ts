import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keyFill, keySelect, keyCheck, island } from "./harness";
import { appended, oneOperation, parseCsv } from "./ledger";
for (const matrix of MATRIX) test(`C5 immutable effective mapping and pinned CSV v2 @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C5", matrix, async c => {
    const input = c.input("C5"), before = c.bound.before;
    await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
    await island(page, "Review effective source mappings");
    for (const [name, value] of [["Exact source item key", input.sourceItemId], ["Exact source unit", input.sourceUnit], ["New effective start (YYYY-MM-DDTHH:mm:ssZ)", input.effectiveFrom], ["Recipe numerator ml", input.numerator], ["Recipe denominator source units", input.denominator], ["Review evidence", input.evidence]]) await keyFill(page.getByLabel(name, { exact: true }), value);
    await keySelect(page.getByLabel("Exact approved target package", { exact: true }), input.packageId);
    await keyCheck(page.getByLabel("I reviewed this mapping version")); await keyFill(page.getByLabel("Type MAP to confirm"), "MAP");
    const key = await c.lostAck("/api/pilot/pos/mappings", () => keyActivate(page.getByRole("button", { name: "Retain and append mapping version" })), async () => {
      await expect(page.getByRole("heading", { name: "Mapping uncertain", exact: true })).toBeVisible();
      await c.reload(); await keyActivate(page.getByRole("button", { name: "Open manual POS corroboration", exact: true }));
      await island(page, "Review effective source mappings");
      await keyActivate(page.getByRole("button", { name: "Retry exact saved mapping", exact: true }));
      await expect(page.getByRole("heading", { name: "Mapping confirmed", exact: true })).toBeVisible();
    });
    const first = await c.read(); oneOperation(before, first, key, "pos_mapping");
    const version = appended(before.mappings, first.mappings);
    expect(version.length).toBe(1);
    const mapping = first.mappings.find(v => v.id === version[0].id)!;
    await keyActivate(page.getByRole("button", { name: "Clear final mapping attempt" }));
    await keySelect(page.getByLabel("Source mapping series", { exact: true }), String(mapping.seriesId));
    await keyFill(page.getByLabel("New effective start (YYYY-MM-DDTHH:mm:ssZ)", { exact: true }), input.nextEffectiveFrom);
    await keyFill(page.getByLabel("Recipe numerator ml", { exact: true }), String(BigInt(input.numerator) * BigInt(2)));
    await keyFill(page.getByLabel("Review evidence", { exact: true }), input.evidence);
    await keyCheck(page.getByLabel("I reviewed this mapping version")); await keyFill(page.getByLabel("Type MAP to confirm"), "MAP");
    await keyActivate(page.getByRole("button", { name: "Retain and append mapping version" }));
    await expect(page.getByRole("heading", { name: "Mapping confirmed", exact: true })).toBeVisible();
    await island(page, "Opt in to synthetic CSV v2 item mapping");
    await keyFill(page.getByLabel("V2 file name", { exact: true }), input.fileName);
    await keyFill(page.getByLabel("Synthetic CSV v2 source", { exact: true }), input.csv);
    await keyActivate(page.getByRole("button", { name: "Parse and retain CSV v2" }));
    const csv = parseCsv(input.csv); expect(csv.length, "Actual fixture must cross the 20-row page").toBeGreaterThan(20);
    expect(csv.every(row => row.source_item_id === input.sourceItemId && Date.parse(row.occurred_at) < Date.parse(input.nextEffectiveFrom))).toBe(true);
    for (let n = 1; n <= csv.length; n++) {
      if (n > 1 && (n - 1) % 20 === 0) await keyActivate(page.getByRole("button", { name: "Next v2 rows", exact: true }));
      await keyActivate(page.getByRole("button", { name: `Review and pin row ${n} mapping`, exact: true }));
      await keyFill(page.getByLabel(`V2 row ${n} reason`, { exact: true }), input.evidence);
    }
    await keyCheck(page.getByLabel("I reviewed every v2 row")); await keyFill(page.getByLabel("Type IMPORT for v2"), "IMPORT");
    await keyActivate(page.getByRole("button", { name: "Retain and commit reviewed v2 batch" }));
    await expect(page.getByRole("heading", { name: "CSV v2 batch confirmed", exact: true })).toBeVisible();
    const after = await c.read(); expect(after.stockDigest === before.stockDigest).toBe(true);
    const rows = appended(before.importRows, after.importRows);
    expect(rows.length).toBe(csv.length);
    expect(rows.every(row => after.importRows.find(r => r.id === row.id)?.mappingVersionId === mapping.id), "Historical event time pins immutable first version despite new head").toBe(true);
    expect(appended(before.mappings, after.mappings).length).toBe(2);
  });
});
