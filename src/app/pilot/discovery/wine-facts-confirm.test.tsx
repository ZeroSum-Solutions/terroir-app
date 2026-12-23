import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyAssertion } from "@/domains/pilot/advice/recovery";
import { candidate } from "@/domains/pilot/advice/fixtures.test-helper";
import { FactsForm } from "./wine-facts-panel";
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("saves wine facts with the word in either case, and never without the tick and a click", async () => {
  const saved = vi.fn();
  function Form() {
    const [consent, setConsent] = useState(false), [word, setWord] = useState("");
    return <FactsForm assertion={emptyAssertion()} selected={candidate} busy={false} blocked={false} consent={consent} word={word} onConsent={setConsent} onWord={setWord} onChange={() => {}} onSubmit={saved} />;
  }
  await act(async () => root.render(<Form />));
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim().startsWith(text))!;
  await act(async () => button("Record wine facts").click());
  const word = container.querySelector<HTMLInputElement>('[aria-label="Type SAVE to confirm"]')!;
  expect(word.getAttribute("autocapitalize")).toBe("characters");
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(word, "save"); word.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(button("Save wine facts").disabled).toBe(true);
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(button("Save wine facts").disabled).toBe(false); expect(saved).not.toHaveBeenCalled();
  await act(async () => button("Save wine facts").click()); expect(saved).toHaveBeenCalledOnce();
});
