import { afterEach, describe, expect, it, vi } from "vitest";
import { applyStoredTheme, GLOBAL_ERROR_SCRIPT, LAYOUT_SCRIPT } from "./inline-scripts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe.each([
  ["the layout script", () => new Function(LAYOUT_SCRIPT)()],
  ["the global error script", () => new Function(GLOBAL_ERROR_SCRIPT)()],
  ["applyStoredTheme", applyStoredTheme],
])("%s", (_name, run) => {
  it.each(["light", "dark"])("applies a stored %s choice", (theme) => {
    localStorage.setItem("terroir-theme", theme);
    run();
    expect(document.documentElement.dataset.theme).toBe(theme);
  });

  it("leaves the system preference alone without a valid choice or storage", () => {
    localStorage.setItem("terroir-theme", "sepia");
    run();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    run();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
