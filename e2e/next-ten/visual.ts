import { expect, type Page } from "@playwright/test";
// Observation only: retain motion that finishes before a later assertion.
export async function observeMotion(page: Page) {
  await page.addInitScript(() => {
    const state = { violations: 0 };
    Object.defineProperty(window, "__nextTenMotion", { value: state });
    const activeDuration = (duration: unknown, iterations: unknown = 1) => {
      const one = Number(duration === "auto" ? 0 : duration), repeat = iterations === "infinite" ? Infinity : Number(iterations);
      return one > 0 && repeat > 0 ? one * repeat : 0;
    };
    const record = (duration: number) => { if (matchMedia("(prefers-reduced-motion: reduce)").matches && duration > 1) state.violations++; };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      record(typeof options === "number" ? activeDuration(options) : activeDuration(options?.duration ?? 0, options?.iterations ?? 1));
      return animate.call(this, frames, options);
    };
    for (const event of ["transitionrun", "animationstart"]) document.addEventListener(event, e => {
      if (!(e.target instanceof Element)) return;
      const style = getComputedStyle(e.target);
      const milliseconds = (value: string) => parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000);
      if (event === "transitionrun") {
        for (const value of style.transitionDuration.split(",")) record(milliseconds(value));
      } else {
        const names = style.animationName.split(",").map(value => value.trim());
        const durations = style.animationDuration.split(",");
        const repeats = style.animationIterationCount.split(",").map(value => value.trim());
        const started = (e as AnimationEvent).animationName;
        for (const [index, name] of names.entries()) {
          if (name === "none" || started && name !== started) continue;
          record(activeDuration(milliseconds(durations[index % durations.length]), repeats[index % repeats.length]));
        }
      }
    }, true);
  });
}
export async function visualCheckpoint(page: Page, width: number, label: string, requireLong = false) {
  const result = await page.evaluate(({ label }) => {
    const visible = [...document.querySelectorAll<HTMLElement>("button,a[href],input,select,textarea,summary")].filter(e => {
      const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
    });
    const small = visible.filter(e => {
      const target = e instanceof HTMLInputElement && ["checkbox", "radio"].includes(e.type) ? e.closest("label") ?? (e.id ? document.querySelector(`label[for="${CSS.escape(e.id)}"]`) : null) : e;
      const r = target?.getBoundingClientRect(); return !r || r.width < 44 || r.height < 44;
    }).length;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let node: Node | null;
    let longVisible = false;
    while ((node = walker.nextNode())) {
      const at = (node.textContent ?? "").indexOf(label); if (at < 0) continue;
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + label.length);
      const rects = [...range.getClientRects()].filter(r => r.width && r.height);
      if (!rects.length) continue;
      let complete = true;
      for (let e = node.parentElement; e; e = e.parentElement) {
        const s = getComputedStyle(e), r = e.getBoundingClientRect();
        if (s.visibility === "hidden" || s.display === "none") complete = false;
        for (const t of rects) {
          if (/(hidden|clip|auto|scroll)/.test(s.overflowX) && (t.left < r.left - 1 || t.right > r.right + 1)) complete = false;
          if (/(hidden|clip|auto|scroll)/.test(s.overflowY) && (t.top < r.top - 1 || t.bottom > r.bottom + 1)) complete = false;
        }
      }
      if (complete) longVisible = true;
    }
    const activeDuration = (duration: unknown, iterations: unknown = 1) => {
      const one = Number(duration === "auto" ? 0 : duration), repeat = iterations === "infinite" ? Infinity : Number(iterations);
      return one > 0 && repeat > 0 ? one * repeat : 0;
    };
    const motion = window as Window & { __nextTenMotion?: { violations: number } };
    return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, controls: visible.length, small, longVisible,
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      motion: motion.__nextTenMotion?.violations ?? -1,
      running: document.getAnimations().filter(a => a.playState === "running" && activeDuration(a.effect?.getTiming().duration ?? 0, a.effect?.getTiming().iterations ?? 1) > 1).length };
  }, { label });
  expect(result.width).toBe(width); expect(result.reduced).toBe(true);
  expect(result.overflow, "No horizontal document overflow at this interaction state").toBe(false);
  expect(result.controls).toBeGreaterThan(0); expect(result.small, "Visible controls need 44px hit areas").toBe(0);
  expect(result.motion, "Reduced motion suppresses completed and running long motion").toBe(0); expect(result.running).toBe(0);
  if (requireLong) expect(result.longVisible, "Full long identity must render inside every clipping ancestor").toBe(true);
}
