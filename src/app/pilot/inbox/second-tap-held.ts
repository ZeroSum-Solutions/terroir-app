import { useEffect } from "react";

/** The second half of a double tap comes within this. */
const DOUBLE_TAP_MS = 400;

/** For a sheet: the second half of a double tap that closes it would hit what it stood over, such as the button that sends a message. */
export function useSecondTapHeld(): void {
  useEffect(() => () => {
    const until = performance.now() + DOUBLE_TAP_MS;
    // The focus moves with the first of these two.
    const parts = ["mousedown", "click"] as const;
    const held = (event: MouseEvent) => {
      if (performance.now() > until) return parts.forEach((part) => window.removeEventListener(part, held, true));
      // `detail` is 0 for a press that came from the keyboard or a screen reader.
      if (event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const part of parts) window.addEventListener(part, held, true);
  }, []);
}
