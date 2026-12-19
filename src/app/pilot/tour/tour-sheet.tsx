"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { Change } from "./stock";
import "./tour.css";

type TourSheetProps = {
  title: string;
  close: () => void;
  /** Present when another sheet sits underneath this one. */
  back?: () => void;
  children: ReactNode;
};

const ROUND =
  "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-pill border border-edge bg-surface text-ink hover:bg-surface-raised focus-ring";

/**
 * A modal sheet on the native dialog element. The dialog's own top layer makes
 * the page behind it inert. Escape steps back one sheet, the backdrop closes
 * them all. On phones it rises from the bottom; on wider screens it docks right.
 */
export function TourSheet({ title, close, back, children }: TourSheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  }, [close]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    // The scrolling body fills the dialog box, so only a backdrop press lands on the dialog itself.
    // Close when the gesture ends, and only if it began and ended on the backdrop: a press that starts
    // there and is released inside the sheet still clicks the dialog (their common ancestor), so the
    // release target is recorded and the click decides. Closing on press would hand the rest of the
    // gesture to whatever sits underneath and lose the opener's focus.
    let downOnBackdrop = false;
    let upOnBackdrop = false;
    const down = (event: PointerEvent) => {
      downOnBackdrop = event.target === dialog;
      upOnBackdrop = false;
    };
    const up = (event: PointerEvent) => { upOnBackdrop = event.target === dialog; };
    const click = (event: MouseEvent) => {
      const whole = downOnBackdrop && upOnBackdrop && event.target === dialog;
      downOnBackdrop = false;
      upOnBackdrop = false;
      if (whole) closeRef.current();
    };
    dialog.addEventListener("pointerdown", down);
    dialog.addEventListener("pointerup", up);
    dialog.addEventListener("click", click);
    return () => {
      dialog.removeEventListener("pointerdown", down);
      dialog.removeEventListener("pointerup", up);
      dialog.removeEventListener("click", click);
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="tour-sheet mx-0 mb-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-hidden rounded-t-card border-0 bg-canvas p-0 text-ink shadow-glass backdrop:bg-scrim sm:ml-auto sm:mr-0 sm:mt-0 sm:h-dvh sm:max-h-none sm:max-w-[480px] sm:rounded-none"
      onCancel={(event) => {
        event.preventDefault();
        (back ?? close)();
      }}
    >
      <div className="max-h-[92dvh] overflow-y-auto overscroll-contain px-md pb-[calc(var(--safe-bottom)+var(--spacing-xl))] sm:h-dvh sm:max-h-none">
        <header className="sticky top-0 z-[var(--z-sticky)] flex items-center gap-sm bg-canvas py-md">
          {back ? (
            <button type="button" className={ROUND} aria-label="Back" onClick={back}>
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          ) : null}
          <h2 id={titleId} className="min-w-0 flex-1 font-serif text-heading-sm leading-tight text-ink">
            {title}
          </h2>
          <button type="button" className={ROUND} aria-label="Close" onClick={close}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

type ChangeConfirmProps = {
  change: Change;
  reason?: string;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Preview of one stock change on the sample cellar, applied only on Confirm. */
export function ChangeConfirm({ change, reason, onCancel, onConfirm }: ChangeConfirmProps) {
  const { wine } = change;
  return (
    <div>
      <p className="font-serif text-subheading text-ink">{wine.name} {wine.vintage}</p>
      <p className="mt-3xs text-body-sm text-grey">{wine.producer} · Bin {wine.bin}</p>
      <p className="tabular mt-lg text-heading-sm font-semibold text-ink">{change.summary}</p>
      {change.action === "count" && reason ? (
        <p className="mt-xs text-body text-ink">Reason · {reason}</p>
      ) : null}
      <p className="mt-sm text-body-sm text-grey">Only the sample cellar will change.</p>
      <div className="mt-lg flex flex-wrap gap-sm">
        <PressButton onClick={onCancel}>Not now</PressButton>
        <PressButton tone="primary" onClick={onConfirm}>Confirm</PressButton>
      </div>
    </div>
  );
}

type ResetConfirmProps = { count: number; onCancel: () => void; onConfirm: () => void };

export function ResetConfirm({ count, onCancel, onConfirm }: ResetConfirmProps) {
  return (
    <div>
      <p className="text-body text-ink">
        Restore all {count} sample wines to their starting quantities and clear this session&apos;s counts.
      </p>
      <div className="mt-lg flex flex-wrap gap-sm">
        <PressButton onClick={onCancel}>Cancel</PressButton>
        <PressButton tone="primary" onClick={onConfirm}>Reset demo</PressButton>
      </div>
    </div>
  );
}

export function InvalidNotice() {
  return (
    <p className="text-body text-ink">
      That change isn&apos;t available. Check the current stock, add a reason for a count, and try again.
    </p>
  );
}
