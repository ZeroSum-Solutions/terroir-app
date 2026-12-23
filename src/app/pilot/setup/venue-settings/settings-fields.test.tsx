import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsFields } from "./settings-fields";
import { listWords } from "./settings-words";

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function mount(timeZone: string) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const page = document.createElement("div"), stored = { timeZone, dayStartHour: null, currency: null };
  document.body.append(page);
  root = createRoot(page);
  await act(async () => root.render(<SettingsFields stored={stored} recorded={[]} values={stored} disabled={false} onEdit={() => {}} />));
  return page;
}

it("keeps the time there moving", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-22T18:42:30Z");
  const ticks: (() => void)[] = [], real = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, wait?: number) => wait === 30_000 ? ticks.push(run) : real(run, wait)) as typeof window.setTimeout);
  const page = await mount("Europe/Paris");
  expect(page.textContent).toMatch(/It is .*7:42/);
  vi.setSystemTime("2026-12-22T18:43:00Z");
  expect(ticks.length).toBeGreaterThan(0);
  await act(async () => ticks.at(-1)!());
  expect(page.textContent).toMatch(/It is .*7:43/);
});

it("says so when this device can't show the time there", async () => {
  expect((await mount("Europe/Nowhere")).textContent).toContain("This device can’t show the time there.");
});

it("names lists plainly", () => {
  expect(listWords(["USD", "EUR", "GBP"])).toBe("USD, EUR and GBP");
});
