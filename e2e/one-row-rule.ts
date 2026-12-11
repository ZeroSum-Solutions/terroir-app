import { expect, type Page } from "@playwright/test";

/** Mobile control usability. Wrapped layouts and accessible scrollers are allowed. */
export type ControlBox = {
  label: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

export type ControlLayout = { controls: ControlBox[]; innerWidth: number };
const CONTROL_SELECTOR = 'button, a[href], select, input, [role="tab"]';

/** Measure the first visible control surface intersecting the viewport. */
export async function measureControlLayout(page: Page, selector: string): Promise<ControlLayout> {
  return page.evaluate(({ selector, controlSelector }) => {
    const visible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
    };
    const surface = Array.from(document.querySelectorAll(selector)).find((element) => {
      const rect = element.getBoundingClientRect();
      return visible(element) && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    const controls = surface ? Array.from(surface.querySelectorAll(controlSelector)).filter(visible) : [];
    return {
      controls: controls.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          label: (element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.tagName).slice(0, 40),
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height,
        };
      }),
      innerWidth: window.innerWidth,
    };
  }, { selector, controlSelector: CONTROL_SELECTOR });
}

/**
 * Each enabled control must accept focus and come into view. Focus exercises
 * native scrolling, including deliberately horizontal components; wrapping and
 * the number of control surfaces are presentation choices, not failures.
 */
export async function expectControlsReachable(page: Page, selector: string, where: string): Promise<void> {
  const index = await page.locator(selector).evaluateAll((elements) => elements.findIndex((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden" &&
      rect.bottom > 0 && rect.top < window.innerHeight;
  }));
  expect(index, `${where}: no control surface in the viewport`).toBeGreaterThanOrEqual(0);
  const controls = page.locator(selector).nth(index).locator(`:is(${CONTROL_SELECTOR}):visible`);
  const count = await controls.count();
  expect(count, `${where}: no visible controls`).toBeGreaterThan(0);
  for (let position = 0; position < count; position += 1) {
    const control = controls.nth(position);
    if (await control.isEnabled()) {
      await control.focus();
      await expect(control, `${where}: control ${position + 1} does not accept focus`).toBeFocused();
    } else {
      await control.scrollIntoViewIfNeeded();
    }
    const clipped = await control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      let left = 0, right = window.innerWidth, top = 0, bottom = window.innerHeight;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const box = parent.getBoundingClientRect();
        if (/^(auto|scroll|hidden|clip)$/.test(style.overflowX)) {
          left = Math.max(left, box.left + parent.clientLeft);
          right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth);
        }
        if (/^(auto|scroll|hidden|clip)$/.test(style.overflowY)) {
          top = Math.max(top, box.top + parent.clientTop);
          bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight);
        }
      }
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const covered = !hit || (hit !== element && !element.contains(hit));
      return covered || rect.left < left - 1 || rect.right > right + 1 || rect.top < top - 1 || rect.bottom > bottom + 1;
    });
    expect(clipped, `${where}: control ${position + 1} remains clipped after focus/scroll`).toBe(false);
  }
  const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(pageOverflow, `${where}: accidental horizontal page overflow`).toBeLessThanOrEqual(1);
}

export const TOUCH_TARGET_MIN_PX = 44;

/** Preserve the mobile touch-target floor independently of layout choices. */
export function expectTouchTargets(layout: ControlLayout, where: string): void {
  const short = layout.controls.filter((control) => control.height < TOUCH_TARGET_MIN_PX);
  expect(short.map((control) => `${control.label} ${control.height}px`),
    `${where}: controls below the ${TOUCH_TARGET_MIN_PX}px touch-target floor`).toEqual([]);
}
