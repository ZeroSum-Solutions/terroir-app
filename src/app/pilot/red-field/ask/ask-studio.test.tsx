import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import type { AskPersona } from "./ask-model";
import { AskStudio } from "./ask-studio";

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

const open = async (persona: AskPersona | null) => {
  const container = await mount(<AskStudio currentYear={2026} initialPersona={persona} />);
  const press = async (name: string | RegExp) => {
    const button = [...container.querySelectorAll("button")].find((item) => { const text = item.textContent?.trim() ?? ""; return typeof name === "string" ? text === name : name.test(text); });
    if (!button) throw new Error(`No button ${name}`);
    await click(button);
  };
  return { container, press, heading: () => container.querySelector("h2")?.textContent };
};

describe("Ask preview", () => {
  it("asks who is here first, then shows that person's screen", async () => {
    const { container, press } = await open(null);
    expect(container.querySelector("h1")?.textContent).toBe("What brings you here?");
    expect(container.querySelector("input")).toBeNull();
    await press("I keep a collection");
    expect(container.querySelector("h1")?.textContent).toBe("What will you open?");
  });
  it("changes nothing until a pour is confirmed, and can undo it", async () => {
    const { container, press, heading } = await open("serve");
    await press(/Fennomar 2024/);
    expect(heading()).toBe("Ready to pour.");
    await press("Pour 150 ml");
    expect(container.textContent).toContain("300 ml → 150 ml left");
    await press("Cancel");
    expect(container.querySelector("article")?.textContent).toContain("300ml left");
    await press("Pour 150 ml"); await press("Confirm");
    expect(heading()).toBe("150 ml poured.");
    await press("Undo");
    expect(heading()).toBe("Ready to pour.");
    expect(container.querySelector("article")?.textContent).toContain("300ml left");
  });
  it("offers someone choosing a wine a bottle and no change", async () => {
    const { container, press, heading } = await open("discover");
    await press("Goat cheese tart");
    expect(heading()).toMatch(/^Try the /);
    expect(container.querySelector("article button")).toBeNull();
    expect(container.querySelector("article")?.textContent).not.toMatch(/\bBin\b/);
  });
});
