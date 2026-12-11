import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locator } from "@playwright/test";
import { keyActivate, keyCheck, keyFill, keySelect, keyboardCheckpoints } from "./keyboard";
function controls(reachable = true, override: Partial<CSSStyleDeclaration> = {}) {
  let active = false, checked = false, value = "", option = 0;
  const keys: string[] = [], stages: string[] = [];
  const style = { outlineStyle: "solid", outlineWidth: "2px", outlineColor: "rgb(20, 30, 40)", boxShadow: "none", ...override };
  const element = { matches: (selector: string) => { if (selector !== ":focus-visible") throw new Error("Unexpected modeled selector"); return active; } };
  vi.stubGlobal("document", { get activeElement() { return active ? element : null; } });
  vi.stubGlobal("getComputedStyle", (target: unknown) => { if (target !== element) throw new Error("Unexpected style target"); return style; });
  const page = { locator: () => ({ count: async () => 2 }), keyboard: {
    press: async (key: string) => { keys.push(key); if (key === "Tab") active = reachable; if (key === "Space") checked = !checked; if (key === "Backspace") value = ""; if (key === "Home") option = 0; if (key === "ArrowDown") option++; if (key === "Enter" && option) value = "second"; },
    type: async (text: string) => { value = text; },
  } };
  const expectExpression = async (expression: string, options: { expectedText?: { string?: string }[] } = {}) => {
    let matches: boolean;
    switch (expression) {
      case "to.be.visible": case "to.be.enabled": matches = true; break;
      case "to.be.focused": matches = active; break;
      case "to.be.checked": matches = checked; break;
      case "to.have.value": matches = value === options.expectedText?.[0]?.string; break;
      default: throw new Error("Unknown modeled matcher: " + expression);
    }
    return { matches, received: value, timedOut: false, log: [] };
  };
  const locator = { constructor: { name: "Locator" }, page: () => page, _expect: expectExpression,
    evaluate: async (fn: (target: Element) => unknown) => fn(element as unknown as Element),
    inputValue: async () => value, isChecked: async () => checked,
    locator: () => ({ evaluateAll: async () => [{ value: "first", disabled: false }, { value: "second", disabled: false }] }),
  } as unknown as Locator;
  keyboardCheckpoints(page as unknown as ReturnType<Locator["page"]>, async stage => { stages.push(stage); });
  return { locator, keys, stages, expectExpression };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("keyboard workflow helpers (explicit element/style model, no browser)", () => {
  it("traverses before activation, edits through keys and inspects dirty/focused states", async () => {
    const c = controls(); await keyFill(c.locator, "exact draft"); await keyCheck(c.locator); await keyActivate(c.locator);
    expect(c.keys).toEqual(["Tab", "ControlOrMeta+A", "Tab", "Space", "Tab", "Enter"]);
    expect(c.stages).toEqual(["focused", "dirty", "focused", "dirty", "focused"]);
  });
  it("uses native select keys and refuses absent options", async () => {
    const c = controls(); await keySelect(c.locator, "second");
    expect(c.keys).toEqual(["Tab", "Home", "ArrowDown", "Enter"]);
    await expect(keySelect(c.locator, "foreign")).rejects.toThrow();
  });
  it("refuses controls absent from the actual Tab order instead of forcing focus", async () => {
    const c = controls(false); await expect(keyActivate(c.locator)).rejects.toThrow();
    expect(c.keys).toHaveLength(10); expect(c.keys.every(key => key === "Tab")).toBe(true);
    expect(c.stages).toEqual([]);
  });
  it.each([
    { outlineColor: "transparent" }, { outlineColor: "rgba(0, 0, 0, 0)" }, { outlineColor: "rgb(0 0 0 / 0%)" },
    { outlineWidth: "0px" }, { outlineStyle: "none" },
    { outlineColor: "transparent", boxShadow: "rgba(0, 0, 0, 0) 0px 0px 0px 2px" },
    { outlineColor: "transparent", boxShadow: "rgb(0, 0, 0) 0px 0px 0px 0px" },
    { outlineStyle: "none", boxShadow: "rgb(20, 30, 40) 0px 0px 0px -2px" },
    { outlineStyle: "none", boxShadow: "rgb(20, 30, 40) 0px 0px 1px -2px" },
    { outlineStyle: "none", boxShadow: "inset rgb(20, 30, 40) 0px 0px 0px 2px" },
    { outlineStyle: "none", boxShadow: "rgb(20, 30, 40) 2px 0px 0px 2px" },
  ])("evaluates the actual focus callback and refuses invisible indicators %j", async style => {
    const c = controls(true, style); await expect(keyActivate(c.locator)).rejects.toThrow();
    expect(c.stages).toEqual([]);
  });
  it.each([
    { outlineColor: "rgba(20, 30, 40, 0.8)" }, { outlineColor: "rgb(20 30 40 / 80%)" },
    { outlineStyle: "none", boxShadow: "rgba(0, 0, 0, 0) 0px 0px 0px 2px, rgb(20, 30, 40) 0px 0px 0px 3px" },
  ])("accepts explicit visible outline or shadow %j", async style => {
    const c = controls(true, style); await keyActivate(c.locator); expect(c.stages).toEqual(["focused"]);
  });
  it("throws for an unknown matcher rather than defaulting to success", async () => {
    const c = controls(); await expect(c.expectExpression("unrecognized.matcher")).rejects.toThrow("Unknown modeled matcher");
  });
});
