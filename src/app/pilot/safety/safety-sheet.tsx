"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

import styles from "./safety.module.css";

/**
 * A native modal dialog, open for as long as it is mounted. Escape and a press on the backdrop close it, but not while
 * something is being sent: the answer has to be seen. Focus starts on the title, so a held Enter confirms nothing, moves
 * there again when the title changes, and goes back to the opener at the end.
 */
export function SafetySheet({ title, busy = false, onClose, children }: { title: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pressedBackdrop = useRef(false);
  const leaving = useRef(false);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    leaving.current = false;
    dialog?.showModal();
    return () => {
      leaving.current = true;
      dialog?.close();
    };
  }, []);
  useEffect(() => heading.current?.focus(), [title]);

  const close = () => { if (!busy) onClose(); };
  return (
    // Escape is the keyboard's way out, so the press on the backdrop needs no key of its own.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      className={styles.sheet}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClose={(event) => {
        // A browser may close it whatever the page says, on a second Escape for example.
        if (leaving.current || event.currentTarget.open) return;
        if (busy) event.currentTarget.showModal(); else onClose();
      }}
      // The content fills the dialog, so only a press that starts and ends on the backdrop lands on it.
      onPointerDown={(event) => { pressedBackdrop.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (pressedBackdrop.current && event.target === event.currentTarget) close(); }}
    >
      <div className={styles.body}>
        <h2 id={titleId} ref={heading} tabIndex={-1} className={`${styles.title} font-serif focus-ring`}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

/** Why something was not saved, or may not have been. It takes the focus that the pressed button lost while it was busy. */
export function SheetProblem({ children }: { children: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // In the middle of a small screen, so that the buttons below it can be seen too.
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "center" });
  }, []);
  return <p ref={ref} role="alert" tabIndex={-1} className={`${styles.problem} focus-ring`}>{children}</p>;
}
