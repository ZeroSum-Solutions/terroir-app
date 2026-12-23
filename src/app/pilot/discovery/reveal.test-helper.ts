import { act } from "react";
import { expect } from "vitest";

/** Nothing around it is hidden or folded away. */
export const isSeen = (element: Element) => !element.closest("[hidden]") && !element.closest("details:not([open])");

/** Opens what an element is folded into, the way a person does: its wine, the advice request, then a disclosure. */
export async function reveal<T extends Element>(element: T): Promise<T> {
  const press = (toggle: Element | null | undefined) => act(async () => { (toggle as HTMLElement).click(); });
  if (element.closest("[hidden]")) {
    const advice = element.closest("#discovery-advice");
    await press(advice ? document.querySelector('[aria-controls="discovery-advice"]') : element.closest("article")?.querySelector("h3 button"));
  }
  const folded = element.closest("details:not([open])");
  if (folded) await press(folded.querySelector("summary"));
  expect(isSeen(element)).toBe(true);
  return element;
}
