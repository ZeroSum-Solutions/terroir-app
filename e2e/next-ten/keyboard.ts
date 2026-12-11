import { expect, type Locator, type Page } from "@playwright/test";
type Stage = "focused" | "dirty";
const checkpoints = new WeakMap<Page, (stage: Stage) => Promise<void>>();
export function keyboardCheckpoints(page: Page, check: (stage: Stage) => Promise<void>) { checkpoints.set(page, check); }
export async function keyReach(locator: Locator) {
  await expect(locator).toBeVisible(); await expect(locator).toBeEnabled();
  const page = locator.page();
  const limit = await page.locator("button,a[href],input,select,textarea,summary,[tabindex]").count() + 8;
  // Always traverse. Already being active must not conceal tabindex=-1.
  let reached = false;
  for (let n = 0; n < limit; n++) {
    await page.keyboard.press("Tab");
    if (await locator.evaluate(e => document.activeElement === e)) { reached = true; break; }
  }
  expect(reached, "Control must be reachable by actual Tab traversal").toBe(true);
  await expect(locator).toBeFocused();
  expect(await locator.evaluate(e => {
    const s = getComputedStyle(e);
    const visibleColor = (raw: string) => {
      const color = raw.trim().toLowerCase();
      if (color === "transparent" || !color) return false;
      if (/^#[0-9a-f]{3}(?:[0-9a-f])?$/.test(color)) return color.length !== 5 || parseInt(color[4], 16) > 0;
      if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(color)) return color.length !== 9 || parseInt(color.slice(7), 16) > 0;
      if (!/^(?:rgba?|hsla?|color)\(/.test(color)) return false;
      const parts = color.slice(color.indexOf("(") + 1, -1);
      const alpha = parts.includes("/") ? parts.split("/")[1].trim() : parts.split(",").length === 4 ? parts.split(",")[3].trim() : "1";
      const opacity = parseFloat(alpha) / (alpha.endsWith("%") ? 100 : 1);
      return Number.isFinite(opacity) && opacity > 0;
    };
    const outline = !["none", "hidden"].includes(s.outlineStyle) && parseFloat(s.outlineWidth) > 0 && visibleColor(s.outlineColor);
    // App focus-ring/focus-ring-inset uses a solid outline. For shadow-only
    // controls support only an unblurred outer ring; unknown geometry refuses.
    const shadow = s.boxShadow.split(/,(?![^(]*\))/).some(part => {
      const colorPattern = /(?:rgba?|hsla?|color)\([^)]*\)|#[0-9a-f]{3,8}\b|\btransparent\b/gi;
      const colors = part.match(colorPattern) ?? [];
      const geometry = part.replace(colorPattern, "").trim().split(/\s+/);
      if (colors.length !== 1 || !visibleColor(colors[0]) || geometry.length !== 4
        || !geometry.every(value => /^-?(?:\d+(?:\.\d*)?|\.\d+)px$/.test(value))) return false;
      const [x, y, blur, spread] = geometry.map(parseFloat);
      return x === 0 && y === 0 && blur === 0 && Number.isFinite(spread) && spread > 0;
    });
    return e.matches(":focus-visible") && (outline || shadow);
  }), "Tab focus must have a visible indicator").toBe(true);
  await checkpoints.get(page)?.("focused");
}
export async function keyActivate(locator: Locator) { await keyReach(locator); await locator.page().keyboard.press("Enter"); }
export async function keyFill(locator: Locator, value: string) {
  await keyReach(locator); const page = locator.page();
  await page.keyboard.press("ControlOrMeta+A");
  if (value) await page.keyboard.type(value); else await page.keyboard.press("Backspace");
  expect(await locator.inputValue() === value, "Keyboard edit must retain exact input bytes").toBe(true); await checkpoints.get(page)?.("dirty");
}
export async function keyCheck(locator: Locator, checked = true) {
  await keyReach(locator);
  if (await locator.isChecked() !== checked) await locator.page().keyboard.press("Space");
  await expect(locator).toBeChecked({ checked }); await checkpoints.get(locator.page())?.("dirty");
}
export async function keySelect(locator: Locator, value: string) {
  await keyReach(locator);
  const values = await locator.locator("option").evaluateAll(options => options.map(o => ({ value: (o as HTMLOptionElement).value, disabled: (o as HTMLOptionElement).disabled })));
  const enabled = values.filter(o => !o.disabled), index = enabled.findIndex(o => o.value === value);
  expect(index, "Exact select option must exist and be enabled").toBeGreaterThanOrEqual(0);
  const page = locator.page(); await page.keyboard.press("Home");
  for (let n = 0; n < index; n++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter"); await expect(locator).toHaveValue(value);
  await checkpoints.get(page)?.("dirty");
}
