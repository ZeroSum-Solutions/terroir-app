import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keySelect, keyCheck, island, type Case } from "./harness";
import { appended, totalPackages, openMl } from "./ledger";
import { countPlanSchema, type CountPlan } from "../../src/domains/custody/count-plan";
async function retainedPlan(c: Case): Promise<CountPlan> {
  const raw = await c.page.evaluate(scope => {
    const found = Object.keys(localStorage).flatMap(key => {
      try { const v: unknown = JSON.parse(localStorage.getItem(key) ?? "null"); if (v && typeof v === "object" && "slices" in v && "targets" in v && "scope" in v && "actorUserId" in v && v.actorUserId === scope.actorUserId && JSON.stringify(v.scope) === JSON.stringify({ actorId: scope.actorId, tenantId: scope.tenantId, venueId: scope.venueId })) return [v]; } catch { /* unrelated browser record */ }
      return [];
    }); return found.length === 1 ? found[0] : null;
  }, { ...c.bound.scope, actorUserId: c.bound.scope.actorUserId });
  const parsed = countPlanSchema.safeParse(raw); if (!parsed.success) throw new Error("Exact retained count plan unavailable");
  return parsed.data;
}
const keys = (selector: CountPlan["slices"][number]["selector"]) => [...selector.bottleIds.map(id => `bottle:${id}`), ...selector.lotLocations.map(p => `lot:${p.lotId}:${p.custodyLocationId}`)].sort();
for (const matrix of MATRIX) test(`C10 complete exact bounded count slices @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C10", matrix, async c => {
    const input = c.input("C10"), before = c.bound.before;
    await expect(page.getByRole("region", { name: "Bounded count plan" })).toBeVisible();
    await keyCheck(page.locator("input[data-count-slice-review]"));
    const plan = await retainedPlan(c), observed = new Map<string, "planned" | "excluded" | "unsupported">();
    const live = before.bottles.filter(b => !b.retired), prepared = new Set(live.map(b => b.lotId));
    for (const b of live) observed.set(`bottle:${b.id}`, b.status === "open" ? "planned" : "excluded");
    for (const b of before.balances) observed.set(`lot:${b.lotId}:${b.locationId}`, prepared.has(b.lotId) && b.quantity <= 1000 ? "planned" : "unsupported");
    expect(plan.targets.length).toBe(observed.size);
    expect(plan.targets.every(t => observed.get(t.key) === t.disposition), "Every actual target is planned, explicitly unsupported or explicitly excluded").toBe(true);
    const eligible = [...observed].filter(([, d]) => d === "planned").map(([key]) => key).sort();
    expect(eligible.length).toBeGreaterThanOrEqual(input.minimumEligible);
    expect(before.balances.filter(b => b.lotId === input.sameLotId && observed.get(`lot:${b.lotId}:${b.locationId}`) === "planned").length).toBeGreaterThanOrEqual(101);
    expect(plan.targets.some(t => t.disposition === "unsupported" && t.quantity > 1000)).toBe(true);
    expect(plan.targets.some(t => t.disposition === "unsupported" && !prepared.has(t.lotId))).toBe(true);
    expect(new Set(plan.targets.map(t => t.label)).size).toBeLessThan(plan.targets.length);
    const selected = plan.slices.flatMap(s => keys(s.selector)).sort();
    expect(JSON.stringify(selected) === JSON.stringify(eligible) && new Set(selected).size === selected.length).toBe(true);
    expect(plan.slices.every(s => keys(s.selector).length >= 1 && keys(s.selector).length <= 100)).toBe(true);
    expect(plan.slices[0].selector.bottleIds.length + plan.slices[0].selector.lotLocations.length).toBe(100);
    await c.reload();
    expect(JSON.stringify((await retainedPlan(c)).slices) === JSON.stringify(plan.slices), "Refresh preserves plan and immutable operation identities").toBe(true);
    const begun: string[] = [], counted: string[] = [];
    for (let index = 0; index < plan.slices.length; index++) {
      const slice = plan.slices[index];
      await keyCheck(page.locator("input[data-count-slice-review]"));
      const requestPromise = page.waitForRequest(r => new URL(r.url()).pathname === "/api/pilot/count" && r.method() === "POST");
      await keyActivate(page.getByRole("button", { name: /^Retain and begin count \(/ }));
      const begin = (await requestPromise).postDataJSON() as { action: string; operationKey: string; command: unknown };
      expect(begin.action === "begin_count" && begin.operationKey === slice.beginOperationKey && JSON.stringify(begin.command) === JSON.stringify(slice.selector)).toBe(true);
      begun.push(begin.operationKey);
      await expect(page.getByRole("heading", { name: "Count snapshot", exact: true })).toBeVisible();
      const observations = page.locator("input[data-count-key]");
      await expect(observations).toHaveCount(keys(slice.selector).length);
      const reviews = page.locator("input[data-count-review-key]");
      await expect(reviews).toHaveCount(keys(slice.selector).length);
      for (const [locator, label] of [[observations, /^Observed (ml|sealed packages) for .+ at .+, ID …[0-9a-f-]{8,}(\/…[0-9a-f-]{8,})?$/], [reviews, /^I checked this (bottle and its observed ml|lot and its observed packages): .+ at .+, ID …/]] as const) {
        for (let n = 0; n < await locator.count(); n++) {
          await expect(locator.nth(n)).toHaveAccessibleName(label);
          await expect(locator.nth(n)).not.toHaveAccessibleName(/[0-9a-f]{8}-[0-9a-f]{4}-/);
        }
        const names = await Promise.all(Array.from({ length: await locator.count() }, (_, n) => locator.nth(n).evaluate(e => e.getAttribute("aria-label"))));
        expect(new Set(names).size, "accessible names stay unique within the cutoff").toBe(names.length);
      }
      const saved = await observations.evaluateAll(elements => elements.map(e => ({ label: e.getAttribute("data-count-key"), value: (e as HTMLInputElement).value })));
      if (index === 0) {
        await c.reload();
        await expect(page.getByRole("heading", { name: "Count snapshot", exact: true })).toBeVisible();
        const restored = await observations.evaluateAll(elements => elements.map(e => ({ label: e.getAttribute("data-count-key"), value: (e as HTMLInputElement).value })));
        expect(JSON.stringify(saved) === JSON.stringify(restored), "Saved exact cutoff observations survive reload").toBe(true);
      }
      for (const id of slice.selector.bottleIds) await keyCheck(page.locator(`input[data-count-review-key="bottle:${id}"]`));
      for (const pair of slice.selector.lotLocations) await keyCheck(page.locator(`input[data-count-review-key="lot:${pair.lotId}:${pair.custodyLocationId}"]`));
      await keySelect(page.getByLabel("Show observations", { exact: true }), "remaining");
      await expect(observations).toHaveCount(0);
      await island(page, "Review count correction");
      if (index === 0) {
        const fullCount = page.waitForRequest(r => new URL(r.url()).pathname === "/api/pilot/count" && r.method() === "POST");
        const key = await c.lostAck("/api/pilot/count", () => keyActivate(page.getByRole("button", { name: "Retain and record whole count", exact: true })), async () => {
          await expect(page.getByText("Exact attempt retained", { exact: true })).toBeVisible();
          await keyActivate(page.getByRole("button", { name: "Check receipt / retry exact attempt", exact: true }));
          await expect(page.getByText(/Count recorded with a matching receipt/)).toBeVisible();
        }); counted.push(key);
        const request = (await fullCount).postDataJSON() as { action: string; operationKey: string; command: { entries: unknown[]; sealedEntries: unknown[] } };
        expect(request.action === "count" && request.operationKey === slice.countOperationKey).toBe(true);
        expect(request.command.entries.length + request.command.sealedEntries.length).toBe(keys(slice.selector).length);
      } else {
        const send = page.waitForRequest(r => new URL(r.url()).pathname === "/api/pilot/count" && r.method() === "POST");
        await keyActivate(page.getByRole("button", { name: "Retain and record whole count", exact: true }));
        const request = (await send).postDataJSON() as { action: string; operationKey: string; command: { entries: unknown[]; sealedEntries: unknown[] } };
        expect(request.action === "count" && request.operationKey === slice.countOperationKey).toBe(true);
        expect(request.command.entries.length + request.command.sealedEntries.length).toBe(keys(slice.selector).length);
        counted.push(request.operationKey); await expect(page.getByText(/Count recorded with a matching receipt/)).toBeVisible();
      }
      const mid = await c.read(), session = appended(before.sessions, mid.sessions).find(s => s.operationKey === slice.beginOperationKey);
      expect(!!session && session.reconciledOperationKey === slice.countOperationKey && JSON.stringify(session.selector) === JSON.stringify(slice.selector)).toBe(true);
      await keyActivate(page.getByRole("button", { name: "Start another count", exact: true }));
    }
    const after = await c.read(), sessions = appended(before.sessions, after.sessions);
    expect(sessions.length).toBe(plan.slices.length);
    expect(new Set(sessions.map(s => s.id)).size).toBe(plan.slices.length);
    expect(new Set(sessions.map(s => s.cutoff)).size).toBe(plan.slices.length);
    expect(JSON.stringify(counted) === JSON.stringify(plan.slices.map(s => s.countOperationKey))).toBe(true);
    expect(begun.length).toBe(counted.length);
    expect(totalPackages(after)).toBe(totalPackages(before)); expect(openMl(after)).toBe(openMl(before));
    const final = await retainedPlan(c); expect(final.currentIndex).toBe(final.slices.length);
    expect(final.slices.every(s => s.status === "complete")).toBe(true);
    await expect(page.getByText(/Unsupported and excluded targets remain uncounted/)).toBeVisible();
  });
});
