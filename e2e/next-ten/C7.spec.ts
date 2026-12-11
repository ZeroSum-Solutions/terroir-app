import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate } from "./harness";
import { parseCsv, totalPackages, openMl } from "./ledger";
for (const matrix of MATRIX) test(`C7 fresh additive private-free inventory CSV @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C7", matrix, async c => {
    await c.reload();
    const [download, response] = await Promise.all([
      page.waitForEvent("download"),
      page.waitForResponse(r => new URL(r.url()).pathname === "/api/pilot/stock/export" && r.request().method() === "GET"),
      keyActivate(page.getByRole("button", { name: "Export current inventory", exact: true })),
    ]);
    expect(response.ok()).toBe(true);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^terroir-inventory-${c.bound.scope.venueId}-[0-9]{8}T[0-9]{6}Z\\.csv$`));
    const stream = await download.createReadStream(); if (!stream) throw new Error("Actual CSV download missing");
    const chunks: Buffer[] = []; let size = 0;
    for await (const value of stream) { const chunk = Buffer.from(value); size += chunk.length; if (size > 16 * 1024 * 1024) throw new Error("Oversized inventory download"); chunks.push(chunk); }
    const parsed = parseCsv(Buffer.concat(chunks).toString("utf8"));
    expect(parsed.filter(row => row.row_kind === "observation" && row.additive === "false").length).toBe(1);
    const rows = parsed.filter(row => row.row_kind !== "observation"); expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.tenant_id === c.bound.scope.tenantId && row.venue_id === c.bound.scope.venueId)).toBe(true);
    const headers = Object.keys(rows[0]);
    expect(headers.some(key => /cost|money|price|source_ref|media|url/.test(key)), "Export contains no private money or media fields").toBe(false);
    expect(rows.every(row => row.additive === "true" || row.additive === "1")).toBe(true);
    expect(new Set(rows.map(r => `${r.row_kind}:${r.lot_id}:${r.location_id}:${r.bottle_id}`)).size).toBe(rows.length);
    const actual = c.bound.before;
    const visible = actual.bottles.filter(b => !b.retired && b.status !== "closed");
    const physical = rows.filter(r => r.row_kind === "physical_bottle");
    expect(new Set(physical.map(r => r.bottle_id)).size).toBe(visible.length);
    for (const bottle of visible) {
      const row = physical.find(r => r.bottle_id === bottle.id); expect(!!row).toBe(true);
      expect(row!.lot_id === bottle.lotId && row!.location_id === bottle.locationId && row!.package_id === bottle.packageId).toBe(true);
      expect(Number(row!.sealed_packages)).toBe(bottle.status === "sealed" ? 1 : 0);
      expect(Number(row!.open_ml)).toBe(bottle.status === "open" ? bottle.ml : 0);
    }
    expect(rows.reduce((n, r) => n + Number(r.sealed_packages), 0)).toBe(totalPackages(actual));
    expect(rows.reduce((n, r) => n + Number(r.open_ml), 0)).toBe(openMl(actual));
    const headersActual = response.headers();
    for (const [key, value] of [["actor", c.bound.scope.actorUserId], ["ledger-actor", c.bound.scope.actorId], ["tenant", c.bound.scope.tenantId], ["venue", c.bound.scope.venueId]]) expect(headersActual[`x-terroir-export-${key}`] === value).toBe(true);
    const identities = rows.map(r => `${r.lot_id}:${r.location_id}:${r.row_kind}:${r.bottle_id}`);
    expect(JSON.stringify(identities) === JSON.stringify([...identities].sort())).toBe(true);
    for (const balance of actual.balances) {
      const prepared = visible.filter(b => b.status === "sealed" && b.lotId === balance.lotId && b.locationId === balance.locationId).length;
      const remainder = rows.filter(r => r.row_kind === "sealed_remainder" && r.lot_id === balance.lotId && r.location_id === balance.locationId);
      expect(remainder.length).toBe(1);
      if (remainder.length) expect(Number(remainder[0].sealed_packages)).toBe(balance.quantity - prepared);
    }
    expect(rows.every(r => Number.isFinite(Date.parse(r.observation_started_utc)) && Number.isFinite(Date.parse(r.observation_completed_utc)))).toBe(true);
    await download.delete(); await c.readonly(await c.read());
  });
});
