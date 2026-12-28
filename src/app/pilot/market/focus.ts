import { useEffect, useRef, type RefObject } from "react";

/**
 * Whether the person is still where they pressed: nothing has the focus, because a button loses it while it is busy, or something in
 * `place` does. Or something around `goal` has it, which nobody chooses: a press on a button in Safari and one on plain text put it there.
 * What was just hidden still has it for a moment, and then a browser takes it away.
 */
export function focusIsFree(place: Element | null, goal: Element | null = place): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest("[hidden]") !== null || place?.contains(active) === true || (goal !== null && active.contains(goal));
}

/**
 * Gives `place` the focus each time `turn` grows, if the person hasn't gone on to something else. Nothing takes the focus while an
 * account check hides the page, so that waits until the page shows.
 */
export function useFocusAt(place: RefObject<HTMLElement | null>, turn: number) {
  const seen = useRef(0);
  useEffect(() => {
    if (turn === seen.current || !place.current || place.current.closest("[hidden]")) return;
    seen.current = turn;
    if (focusIsFree(null, place.current)) place.current.focus();
  });
}

const AWAY = "data-away";
/**
 * A sheet that is open in a hidden place would still block everything beside it, so it is put away until the place shows again. It isn't
 * told, so it keeps what was typed in it, and an answer that comes meanwhile is on it when it's back.
 */
export function useNoSheets(place: RefObject<HTMLElement | null>, isHidden: boolean) {
  useEffect(() => {
    const box = place.current;
    if (!isHidden || !box) return;
    const untold = (event: Event) => event.stopPropagation();
    box.addEventListener("close", untold, true);
    box.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((sheet) => { sheet.setAttribute(AWAY, ""); sheet.close(); });
    return () => box.removeEventListener("close", untold, true);
  }, [place, isHidden]);
  useEffect(() => {
    if (isHidden) return;
    place.current?.querySelectorAll<HTMLDialogElement>(`dialog[${AWAY}]`).forEach((sheet) => {
      // The place can be in another one that is still hidden.
      if (sheet.closest("[hidden]")) return;
      sheet.removeAttribute(AWAY);
      // The button that opened it stands before it. A browser gives the focus back to what has it now.
      if (sheet.previousElementSibling instanceof HTMLElement) sheet.previousElementSibling.focus({ preventScroll: true });
      sheet.showModal();
      sheet.querySelector<HTMLElement>("[role=alert]")?.focus();
    });
  });
}

/** The places around something that can take the focus, the nearest first: a row or a part of the page, or the title of a section. */
function placesAround(target: Element, box: Element): HTMLElement[] {
  const around = target.parentElement;
  if (!around || !box.contains(around)) return [];
  const place = around.matches("section") ? around.querySelector<HTMLElement>("h2[tabindex='-1']") : around.matches("[tabindex='-1']") ? around : null;
  return [...(place ? [place] : []), ...placesAround(around, box)];
}

/**
 * A read can take away what has the focus, such as the button of a step that nobody can take any more. The reader then goes on at the
 * nearest place around it that is still there. `box` belongs to the component that draws again with every read.
 */
export function useFocusKept(box: RefObject<HTMLElement | null>) {
  const last = useRef<{ target: Element; around: HTMLElement[] } | null>(null);
  useEffect(() => {
    const place = box.current;
    if (!place) return;
    const enter = ({ target }: FocusEvent) => { last.current = target instanceof Element ? { target, around: placesAround(target, place) } : null; };
    const leave = ({ relatedTarget }: FocusEvent) => { if (relatedTarget instanceof Node && !place.contains(relatedTarget)) last.current = null; };
    place.addEventListener("focusin", enter);
    place.addEventListener("focusout", leave);
    return () => {
      place.removeEventListener("focusin", enter);
      place.removeEventListener("focusout", leave);
    };
  }, [box]);
  // After the effects of what is inside, which may have a better place for it.
  useEffect(() => {
    if (!last.current || last.current.target.isConnected || box.current?.closest("[hidden]")) return;
    const { around } = last.current;
    last.current = null;
    if (focusIsFree(null)) (around.find((place) => place.isConnected) ?? box.current)?.focus({ preventScroll: true });
  });
}
