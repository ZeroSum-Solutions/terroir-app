import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "@playwright/test";
import { observeMotion, visualCheckpoint } from "./visual";
const label = "Long exact package identity " + "x".repeat(100);
const rect = (right = 300) => ({ left: 0, right, top: 0, bottom: 44, width: right, height: 44 });
/** Explicit data model only. No DOM environment, navigation, loader or network. */
function fixture() {
  const marker = {} as Animation;
  class ModelElement {
    parentElement: ModelElement | null = null;
    style = { overflowX: "visible", overflowY: "visible", visibility: "visible", display: "block", transitionDuration: "0s", animationDuration: "0s", animationIterationCount: "1", animationName: "modeled-motion" };
    rectangle = rect();
    getBoundingClientRect() { return this.rectangle; }
    animate() { return marker; }
  }
  const body = new ModelElement(), html = new ModelElement(), clip = new ModelElement(), paragraph = new ModelElement(), button = new ModelElement();
  body.parentElement = html; clip.parentElement = body; clip.style.overflowX = "hidden"; paragraph.parentElement = clip;
  const text = { textContent: label, parentElement: paragraph };
  const listeners = new Map<string, ((event: { target: ModelElement; animationName?: string }) => void)[]>();
  const animations: { playState: string; effect: { getTiming(): { duration: number; iterations: number } } }[] = [];
  const document = {
    body, documentElement: Object.assign(html, { scrollWidth: 320 }),
    querySelectorAll: () => [button],
    createTreeWalker: () => { let read = false; return { nextNode: () => { if (read) return null; read = true; return text; } }; },
    createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(280)] }),
    getAnimations: () => animations,
    addEventListener: (name: string, callback: (event: { target: ModelElement; animationName?: string }) => void) => { listeners.set(name, [...listeners.get(name) ?? [], callback]); },
  };
  const window = { __nextTenMotion: { violations: 0 } };
  for (const [name, value] of Object.entries({ document, window, innerWidth: 320, NodeFilter: { SHOW_TEXT: 4 }, Element: ModelElement, HTMLElement: ModelElement, HTMLInputElement: class {}, getComputedStyle: (e: ModelElement) => e.style, matchMedia: () => ({ matches: true }) })) vi.stubGlobal(name, value);
  const page = { evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg), addInitScript: async (fn: () => void) => fn() } as unknown as Page;
  const startObserver = async () => { Reflect.deleteProperty(window, "__nextTenMotion"); await observeMotion(page); };
  const dispatch = (name: string, animationName = "modeled-motion") => { const callbacks = listeners.get(name); if (!callbacks?.length) throw new Error("Missing modeled listener"); for (const callback of callbacks) callback({ target: button, animationName }); };
  const animate = (duration: number, iterations = 1) => (ModelElement.prototype.animate as unknown as (frames: unknown[], options: { duration: number; iterations: number }) => Animation).call(button, [], { duration, iterations });
  return { page, document, window, body, html, clip, button, animations, marker, startObserver, dispatch, animate };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("interaction-state visual guards (explicit model, no browser)", () => {
  it.each(["clip", "body", "html"] as const)("rejects identity clipping at %s, including body and root", async ancestor => {
    const c = fixture(); await visualCheckpoint(c.page, 320, label, true);
    c[ancestor].rectangle = rect(100); c[ancestor].style.overflowX = "hidden";
    await expect(visualCheckpoint(c.page, 320, label, true)).rejects.toThrow();
  });
  it("rejects intermediate overflow and undersized targets", async () => {
    const c = fixture(); c.document.documentElement.scrollWidth = 321;
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
    c.document.documentElement.scrollWidth = 320; c.button.rectangle = rect(30);
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it("accepts a one-millisecond single iteration while preserving the animate result", async () => {
    const c = fixture(); await c.startObserver(); expect(c.animate(1)).toBe(c.marker);
    await visualCheckpoint(c.page, 320, label);
  });
  it.each([1000, Infinity])("retains completed short repeated WAAPI motion (%s iterations)", async iterations => {
    const c = fixture(); await c.startObserver(); expect(c.animate(1, iterations)).toBe(c.marker);
    expect(c.animations).toHaveLength(0);
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it("detects running short repeated animation independently of retained observations", async () => {
    const c = fixture(); c.animations.push({ playState: "running", effect: { getTiming: () => ({ duration: 1, iterations: 1000 }) } });
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it.each(["1000", "infinite"])("dispatches actual CSS observer logic and retains repeated motion (%s)", async iterations => {
    const c = fixture(); await c.startObserver(); c.button.style.animationDuration = "1ms"; c.button.style.animationIterationCount = iterations;
    c.dispatch("animationstart"); c.button.style.animationDuration = "0s";
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it("cycles CSS iteration lists and retains actual transition observer violations", async () => {
    const c = fixture(); await c.startObserver(); c.button.style.animationName = "first, second"; c.button.style.animationDuration = "0s, 1ms"; c.button.style.animationIterationCount = "1000";
    c.dispatch("animationstart", "second"); await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
    const transition = fixture(); await transition.startObserver(); transition.button.style.transitionDuration = "0.25s";
    transition.dispatch("transitionrun"); transition.button.style.transitionDuration = "0s";
    await expect(visualCheckpoint(transition.page, 320, label)).rejects.toThrow();
  });
  it("records the completed second animation when durations are shorter than iteration counts", async () => {
    const c = fixture(); await c.startObserver();
    c.button.style.animationName = "first, second"; c.button.style.animationDuration = "1ms"; c.button.style.animationIterationCount = "1, 1000";
    c.dispatch("animationstart", "first"); await visualCheckpoint(c.page, 320, label);
    c.dispatch("animationstart", "second"); c.button.style.animationDuration = "0s";
    expect(c.animations).toHaveLength(0);
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it("cycles a shorter iteration list across the complete animation-name list", async () => {
    const c = fixture(); await c.startObserver();
    c.button.style.animationName = "first, second, third"; c.button.style.animationDuration = "1ms"; c.button.style.animationIterationCount = "1000, 1";
    c.dispatch("animationstart", "second"); await visualCheckpoint(c.page, 320, label);
    c.dispatch("animationstart", "third"); c.button.style.animationDuration = "0s";
    await expect(visualCheckpoint(c.page, 320, label)).rejects.toThrow();
  });
  it("allows modeled zero/short CSS motion and rejects unknown event dispatch", async () => {
    const c = fixture(); await c.startObserver(); c.button.style.animationDuration = "1ms";
    c.dispatch("animationstart"); c.button.style.transitionDuration = "0.001s"; c.dispatch("transitionrun");
    await visualCheckpoint(c.page, 320, label);
    expect(() => c.dispatch("not-registered")).toThrow("Missing modeled listener");
  });
});
