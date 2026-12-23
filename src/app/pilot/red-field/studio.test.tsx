import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import type { RedScreen } from "./model";
import { RedFieldStudio } from "./studio";

// Vitest imports a photo as a plain path, so next/image has no size to read.
vi.mock("next/image", () => ({ default: ({ src, alt, className }: { src: string; alt: string; className?: string }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img src={src} alt={alt} className={className} />
) }));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: true, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

const open = async (screen: RedScreen) => {
  const container = await mount(<RedFieldStudio currentYear={2026} initialScreen={screen} />);
  const press = async (name: string) => {
    const button = [...container.querySelectorAll("button")].filter((item) => item.textContent?.trim() === name).at(-1);
    if (!button) throw new Error(`No button ${name}`);
    await click(button);
  };
  const said = () => container.querySelector('[role="status"]')?.textContent;
  return { container, press, said };
};

describe("Red Field preview", () => {
  it("changes nothing until a bottle is confirmed, then lowers its count and the total", async () => {
    const { container, press, said } = await open("open");
    expect(container.textContent).toContain("2 bottles in bin A5");
    await press("Open one"); await press("Cancel");
    expect(container.textContent).toContain("2 bottles in bin A5");
    await press("Open one"); await press("Confirm");
    expect(container.textContent).toContain("1 bottle in bin A5");
    expect(said()).toContain("1 bottle left.");
    await press("Cellar");
    expect(container.querySelector("h1")?.textContent).toContain("86");
  });
  it("takes a pour from the open bottle", async () => {
    const { container, press, said } = await open("pour");
    expect(container.textContent).toContain("520 ml left");
    await press("Pour 150 ml"); await press("Confirm");
    expect(container.textContent).toContain("370 ml left");
    expect(said()).toContain("370 ml left.");
  });
  it("marks the current screen in the navigation", async () => {
    const { container, press } = await open("cellar");
    await press("Racks");
    expect(container.querySelector('nav [aria-current="page"]')?.textContent).toBe("Racks");
  });
});
