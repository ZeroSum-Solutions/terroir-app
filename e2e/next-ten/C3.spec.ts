import { test, expect } from "@playwright/test";
import { MATRIX, TAGS } from "./contract";
import { runCase, keyActivate, keyFill, keyCheck, island } from "./harness";
import { appended, oneOperation, totalPackages } from "./ledger";
for (const matrix of MATRIX) test(`C3 historical same bottle audited undo @${matrix} ${TAGS}`, async ({ page }, info) => {
  await runCase(page, info, "C3", matrix, async c => {
    const input = c.input("C3"), before = c.bound.before;
    const original = before.events.find(e => e.id === input.undoEventId);
    const bottle = before.bottles.find(b => b.id === input.bottleId);
    expect(!!original && !!bottle && original.bottleId === bottle.id && ["pour", "waste"].includes(original.kind)).toBe(true);
    expect(before.events.filter(e => e.bottleId === input.bottleId).length, "Actual fixture crosses the first history page").toBeGreaterThan(20);
    await keyFill(page.getByLabel("Find a bottle"), input.bottleId);
    await keyActivate(page.getByRole("button", { name: new RegExp(`^History: .*bottle ${input.bottleId.slice(-6)}$`) }));
    await island(page, "Bottle history");
    const history = page.getByRole("region", { name: "Bottle history entries" });
    const eventsList = history.getByRole("list", { name: "Bottle history, newest first" });
    await expect(eventsList).toBeVisible();
    await expect(eventsList.locator(":scope > li")).toHaveCount(20);
    await expect(history.getByRole("button", { name: new RegExp(`^Undo .*entry ${input.undoEventId.slice(-6)}$`) }), "Required historical target must be beyond the first page").toHaveCount(0);
    while (await history.getByRole("button", { name: /^Show earlier entries/ }).count()) await keyActivate(history.getByRole("button", { name: /^Show earlier entries/ }));
    await expect(history.getByRole("list", { name: "Bottle history, newest first" }).locator(":scope > li")).toHaveCount(before.events.filter(e => e.bottleId === input.bottleId).length);
    const undo = history.getByRole("button", { name: new RegExp(`^Undo .*entry ${input.undoEventId.slice(-6)}$`) });
    await keyActivate(undo); await keyCheck(history.getByLabel("This same bottle is in front of me.", { exact: true }));
    const key = await c.lostAck("/api/pilot/service", () => keyActivate(history.getByRole("button", { name: /^Put \d+ ml back$/ })), async () => {
      await expect(page.getByText("Waiting for confirmation", { exact: true })).toBeVisible();
      await c.reload(); await keyActivate(page.getByRole("button", { name: "Check and send again", exact: true }));
      await expect(page.getByText("Recorded", { exact: true })).toBeVisible();
    });
    const after = await c.read(); oneOperation(before, after, key);
    const events = appended(before.events, after.events); expect(events.length).toBe(1);
    expect(events[0].reversesId === input.undoEventId && events[0].bottleId === input.bottleId).toBe(true);
    const restored = Number(original!.before.remainingMl) - Number(original!.after.remainingMl);
    expect(after.bottles.find(b => b.id === input.bottleId)!.ml).toBe(bottle!.ml + restored);
    expect(totalPackages(after)).toBe(totalPackages(before));
    await keyFill(page.getByLabel("Find a bottle"), input.bottleId);
    // After the undo the bottle may still be the chosen one, which hides its quick buttons.
    const pickAgain = page.getByRole("button", { name: new RegExp(`^History: .*bottle ${input.bottleId.slice(-6)}$`) });
    if (await pickAgain.count()) await keyActivate(pickAgain);
    await island(page, "Bottle history");
    await expect(eventsList).toBeVisible();
    await expect(eventsList.locator(":scope > li")).toHaveCount(20);
    while (await history.getByRole("button", { name: /^Show earlier entries/ }).count()) await keyActivate(history.getByRole("button", { name: /^Show earlier entries/ }));
    await expect(eventsList.locator(":scope > li")).toHaveCount(before.events.filter(e => e.bottleId === input.bottleId).length + 1);
    const exactOriginal = eventsList.locator(":scope > li").filter({ has: page.getByText(new RegExp(`^Entry ${input.undoEventId.slice(-6)} `)) });
    await expect(exactOriginal).toHaveCount(1);
    await keyActivate(exactOriginal.locator("summary"));
    await expect(exactOriginal.getByText("Undone later. This entry stays in the history.", { exact: true })).toBeVisible();
  });
});
