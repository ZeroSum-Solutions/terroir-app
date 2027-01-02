"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

import { focusIsFree } from "./free-focus";
import styles from "./safety.module.css";
import { useSettledPress } from "./settled-press";

/** Whether the page around a sheet shows, or is hidden while it is asked who is here, or is stuck there with a button that asks again. */
export const AroundSheets = createContext<"shown" | "asking" | "stuck">("shown");

/**
 * A native modal dialog, open for as long as it is mounted. Escape and a press on the backdrop close it, but not while
 * something is being sent: the answer has to be seen. Focus starts on the title, so a held Enter confirms nothing, and moves
 * there again when the title changes. At the end the browser gives it back to what had it when the sheet opened. Some browsers
 * leave it nowhere after a press on a button, so pass that button as `opener`. `notice` is anything else that moves what is on
 * the sheet, such as a problem: right after that, and after it opens, a press does nothing.
 *
 * It takes every press, also one on the button of a page that is stuck. So it takes none as long as the page is hidden after
 * that, and starts on its title again with the page. It counts as open all the time: whoever would take away what is around it
 * asks for `dialog[open]` first, because what was typed in it would go too.
 */
export function SafetySheet({ title, opener, notice = null, busy = false, onClose, children }: {
  title: string; opener?: RefObject<HTMLElement | null>; notice?: string | null; busy?: boolean; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pressedBackdrop = useRef(false);
  const leaving = useRef(false);
  const page = useContext(AroundSheets);
  const isApart = useRef(false);
  const settledPress = useSettledPress(`${title} ${notice} ${page}`);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    leaving.current = false;
    if (opener?.current && focusIsFree(null, opener.current)) opener.current.focus({ preventScroll: true });
    dialog?.showModal();
    return () => {
      leaving.current = true;
      dialog?.close();
    };
  }, [opener]);
  useEffect(() => { heading.current?.focus(); }, [title]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (page === "stuck") {
      // Nobody is told that it closed. It is open again at once, in its hidden place.
      dialog.addEventListener("close", (event) => event.stopImmediatePropagation(), { capture: true, once: true });
      dialog.close();
      dialog.setAttribute("open", "");
      isApart.current = true;
    } else if (page === "shown" && isApart.current) {
      isApart.current = false;
      if (opener?.current && focusIsFree(null, opener.current)) opener.current.focus({ preventScroll: true });
      dialog.removeAttribute("open");
      dialog.showModal();
      heading.current?.focus();
    }
  }, [page, opener]);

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
      onClickCapture={settledPress}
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

/**
 * Why something was not saved, or may not have been. It takes the focus that the pressed button lost while it was busy, and
 * comes into view even for a person who has scrolled on, because it has to be seen. A person who has gone on with something
 * else on the page, which has the focus now, is left there.
 */
export function SheetProblem({ children, check }: { children: string; /** Another value when a page that was hidden is back. */ check?: unknown }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const waits = useRef(true);
  useEffect(() => {
    const problem = ref.current;
    if (!problem || !waits.current) return;
    // A page that is hidden, while the account is checked, takes no focus.
    waits.current = problem.closest("[hidden]") !== null;
    if (waits.current || !focusIsFree(problem.closest("dialog") ?? problem.closest("li, form"))) return;
    // In the middle of a small screen, so that the buttons below it can be seen too.
    problem.focus({ preventScroll: true });
    problem.scrollIntoView({ block: "center" });
  }, [check]);
  return <p ref={ref} role="alert" tabIndex={-1} className={`${styles.problem} focus-ring`}>{children}</p>;
}

/** What is missing in one field, whose control has the focus. A small screen may show the control and not this, so it comes into view. */
export function FieldProblem({ id, children }: { id: string; children: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // In braces: newer browsers answer with a promise, which React would take for a cleanup.
  useEffect(() => { ref.current?.scrollIntoView({ block: "center" }); }, []);
  return <p id={id} ref={ref} role="alert" className={styles.problem}>{children}</p>;
}
