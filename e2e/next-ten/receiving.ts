import { safeReceivingStorage } from "./storage-privacy";
import { expect } from "@playwright/test";
import { type Case, keyActivate, keyFill, keySelect } from "./harness";
export async function choose(c: Case, search: string, packageId?: string) {
  const { page } = c;
  await keyFill(page.getByLabel("Find an approved product", { exact: true }), search);
  await keyActivate(page.locator("[data-pilot-receiving-search]"));
  if (packageId) {
    const choice = page.getByRole("list", { name: "Matching products" }).locator("li").filter({ hasText: packageId });
    await expect.poll(async () => await page.getByRole("heading", { name: "Review and confirm", exact: true }).isVisible() || await choice.count() > 0, { message: "Actual scoped lookup must resolve an exact package or explicit choice" }).toBe(true);
    if (await choice.count()) await keyActivate(choice.getByRole("button"));
  }
  await expect(page.getByRole("heading", { name: "Review and confirm", exact: true })).toBeVisible();
}
export async function review(c: Case, row: { planned: number; arrived: number; accepted: number; excluded: number; disposition: string; reason: string }) {
  const { page } = c;
  await keyFill(page.getByLabel("Accepted packages", { exact: true }), String(row.accepted));
  for (const [id, value] of [["planned", row.planned], ["arrived", row.arrived], ["excluded", row.excluded]] as const) await keyFill(page.locator(`#delivery-${id}`), String(value));
  await keySelect(page.locator("#delivery-disposition"), row.disposition);
  await keyFill(page.locator("#delivery-note"), row.reason);
  await keyActivate(page.getByRole("button", { name: "Confirm delivery comparison", exact: true }));
  await expect(page.getByRole("button", { name: "Delivery row reviewed", exact: true })).toBeVisible();
}
export async function noPrivateBrowserStorage(c: Case) {
  const entries = await c.page.evaluate(() => [localStorage, sessionStorage].flatMap(storage => Object.keys(storage).map(key => ({ key, raw: storage.getItem(key) ?? "" }))));
  const scope = { actorUserId: c.bound.scope.actorUserId, businessId: c.bound.scope.tenantId, venueId: c.bound.scope.venueId };
  expect(safeReceivingStorage(entries, scope), "Both storage surfaces must contain only scoped cost-free records or the exact private pointer").toBe(true);
}
