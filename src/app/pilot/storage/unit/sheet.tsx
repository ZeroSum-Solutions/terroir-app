"use client";

import { useEffect, useId, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";

import styles from "../storage.module.css";

const DOUBLE_TAP_MS = 400;
/** Stops a press that can be the second half of a double tap. `detail` is 0 for one that came from the keyboard or a screen reader. */
function settle(event: Pick<MouseEvent, "detail" | "preventDefault" | "stopPropagation">, since: number) {
  if (event.detail === 0 || performance.now() - since > DOUBLE_TAP_MS) return;
  event.preventDefault();
  event.stopPropagation();
}
/**
 * A native modal dialog for as long as it is mounted. Escape and a press beside it close it, but not while something is sent: the
 * answer has to be seen. The focus starts on the title, and the browser gives it back at the end. The second half of a double tap does
 * nothing, in the sheet and on what lies under it. A modal keeps the rest of the page from being pressed, so it steps aside while the page is held for an account check, and
 * comes back when `check` says that the account was confirmed again.
 */
export function Sheet({ title, busy, check, onClose, children }: { title: string; busy: boolean; check: number; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(0);
  const beside = useRef(false);
  /** The page closed it itself: for good, or until the account is confirmed. */
  const aside = useRef(false);
  /** What had the focus last. */
  const focused = useRef<HTMLElement | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    const shown = dialog.current;
    if (!shown || shown.open) return;
    const before = focused.current;
    aside.current = false;
    shown.showModal();
    // When it comes back, a long list stays where the person was in it.
    (before?.isConnected ? before : heading.current)?.focus({ preventScroll: before !== null });
    opened.current = performance.now();
  }, [check]);
  useLayoutEffect(() => {
    // Kept, because the timer below can come when a test has taken its window away.
    const [shown, page] = [dialog.current, window];
    return () => {
      aside.current = true;
      shown?.close();
      // Under a button of the sheet can be a slot, or a link of the tab bar.
      const closed = performance.now();
      const guard = (event: globalThis.MouseEvent) => settle(event, closed);
      page.addEventListener("click", guard, true);
      setTimeout(() => page.removeEventListener("click", guard, true), DOUBLE_TAP_MS);
    };
  }, []);
  useEffect(() => {
    const held = () => { aside.current = true; dialog.current?.close(); };
    window.addEventListener("terroir:session-changed", held);
    return () => window.removeEventListener("terroir:session-changed", held);
  }, []);

  const close = () => { if (!busy) onClose(); };
  return (
    // Escape is the keyboard's way out, so the press beside it needs no key of its own.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialog} className={styles.sheet} aria-labelledby={id} onClickCapture={(event) => settle(event, opened.current)}
      onFocus={({ target }) => { focused.current = target; }}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClose={({ currentTarget }) => {
        // A browser may close it whatever the page says, on a second Escape for example.
        if (aside.current || currentTarget.open) return;
        if (busy) currentTarget.showModal(); else onClose();
      }}
      // The content fills the dialog, so only a press that starts and ends beside it lands on the dialog itself.
      onPointerDown={(event) => { beside.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (beside.current && event.target === event.currentTarget) close(); }}
    >
      <div className={styles.sheetBody}>
        <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading outline-none">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
