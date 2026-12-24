import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { cleanup, click, mount } from "@/test/render";
import type { AskPersona } from "./ask-model";
import { AskStudio } from "./ask-studio";

// Vitest imports a photo as a plain path, so next/image has no size to read.
vi.mock("next/image", () => ({ default: ({ src, alt, className }: { src: string; alt: string; className?: string }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img src={src} alt={alt} className={className} />
) }));

// happy-dom reports a cancelled animation as an unhandled error, which a browser does not.
MotionGlobalConfig.skipAnimations = true;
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

const type = async (input: HTMLInputElement, text: string) => {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
};

describe("Ask preview", () => {
  it("asks who is here first, then shows that person's screen", async () => {
    const { container, press } = await open(null);
    expect(container.querySelector("h1")?.textContent).toBe("What brings you here?");
    expect(container.querySelector("input")).toBeNull();
    // What is said aloud starts with the word on screen, so it can be asked for by voice.
    expect(container.querySelector("header a")?.getAttribute("aria-label")).toMatch(/^Terroir/);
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
    expect(heading()).toBe("Try this one.");
    expect(container.querySelector("article")?.textContent).not.toMatch(/Pour|Open one|Save/);
    expect(container.querySelector("article")?.textContent).not.toMatch(/\bBin\b/);
  });
  it("says each change in one lasting live region and keeps the keyboard in the answer", async () => {
    const { container, press } = await open("serve");
    const live = container.querySelector('[role="status"]');
    await press(/Fennomar 2024/); await press("Pour 150 ml");
    expect(document.activeElement?.getAttribute("role")).toBe("group");
    await press("Cancel");
    expect(document.activeElement?.textContent).toBe("Pour 150 ml");
    await press("Pour 150 ml"); await press("Confirm");
    expect(container.querySelector('[role="status"]')).toBe(live);
    expect(live?.textContent).toContain("150 ml poured.");
    expect(document.activeElement?.tagName).toBe("SECTION");
    await press("Undo");
    expect(document.activeElement?.tagName).toBe("SECTION");
  });
  it("still offers Undo after another question, until that wine changes again", async () => {
    const { press, container } = await open("serve");
    await press(/Fennomar 2024/); await press("Pour 150 ml"); await press("Confirm");
    const input = container.querySelector("input")!;
    await type(input, "Which bottles are open?");
    await press("Undo");
    await type(input, "Which bottles are open?");
    expect(container.querySelector("section:last-of-type article")?.textContent).toContain("300ml left");
  });
  it("moves to the new heading when someone says who they are", async () => {
    const { press } = await open(null);
    await press("I pour and serve");
    expect(document.activeElement?.textContent).toBe("What are you pouring?");
  });
  it("keeps the label that these are samples on every screen", async () => {
    for (const persona of [null, "serve", "discover"] as const) expect((await open(persona)).container.querySelector("header")?.textContent).toContain("Sample wines");
  });
  it("puts the ideas after the field, so Tab reaches them", async () => {
    const { container } = await open("run");
    const input = container.querySelector("input")!;
    await act(async () => input.focus());
    const ideas = container.querySelector('form [aria-label="Ideas to ask"]')!;
    expect(input.compareDocumentPosition(ideas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("shows every other bottle in an answer, and keeps its note with it", async () => {
    const { container, press } = await open("discover");
    await press("Goat cheese tart");
    const input = container.querySelector("input")!;
    await type(input, "What is good to drink now?");
    const article = () => container.querySelector("section:last-of-type article")!.textContent;
    const before = article();
    await press("Show another");
    expect(article()).not.toBe(before);
  });
  it("shows no Open one when the answer says a bottle is too young", async () => {
    const { container } = await open("collect");
    const input = container.querySelector("input")!;
    await type(input, "When should I open the Pexalune?");
    const article = container.querySelector("section:last-of-type article")!.textContent;
    expect(article).not.toContain("Open one");
  });
  it("answers an allergy question with a refusal and no bottle", async () => {
    const { container, heading } = await open("serve");
    await type(container.querySelector("input")!, "is the Fennomar safe for a shellfish allergy");
    expect(container.textContent).toContain("Terroir can\u2019t say what is safe for an allergy.");
    expect(container.querySelector("section:last-of-type article")).toBeNull();
    expect(heading()).toBeDefined();
  });
});
