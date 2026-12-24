"use client";

import { animate, useInView } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type Ref, type ReactNode } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";

const TONES = {
  ink: "bg-(--rf-ink) text-(--rf-white) hover:bg-(--rf-red)",
  field: "border border-(--rf-edge) bg-(--rf-field) text-(--rf-ink) hover:bg-(--rf-ink) hover:text-(--rf-white)",
  red: "bg-(--rf-red) text-(--rf-white) hover:bg-(--rf-ink)",
};
export const action = (tone: keyof typeof TONES, className?: string) =>
  cn("inline-flex min-h-12 items-center justify-center rounded-2xl px-5 text-[15px] font-semibold transition motion-safe:active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45", TONES[tone], className);

export function RedButton({ tone = "ink", className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES; ref?: Ref<HTMLButtonElement> }) {
  return <button type="button" {...props} className={action(tone, className)} />;
}

/** Counts up to the value the first time it is seen, then follows changes. Readers get only the real value. */
export function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const seen = useInView(ref, { once: true });
  const reduced = useTerroirReducedMotion();
  useEffect(() => {
    const node = ref.current;
    if (!node || !seen) return;
    const write = (next: number) => { shown.current = next; node.textContent = Math.round(next).toLocaleString("en-US"); };
    if (reduced) { write(value); return; }
    const run = animate(shown.current, value, { duration: 0.9, ease: [0.16, 1, 0.3, 1], onUpdate: write });
    return () => run.stop();
  }, [value, seen, reduced]);
  return <><span className="sr-only">{value.toLocaleString("en-US")}</span><span ref={ref} aria-hidden="true">{value.toLocaleString("en-US")}</span></>;
}

const SHEET_TONES = { white: "bg-(--rf-white)", red: "bg-(--rf-red)", pink: "bg-(--rf-pink)" };
export type SheetTone = keyof typeof SHEET_TONES;

/**
 * A native modal dialog: Escape and a press on the backdrop close it. Focus starts on
 * the title, so a held Enter confirms nothing, and goes back to the opener, or to the screen's heading if that is gone.
 */
export function RedSheet({ title, tone = "white", close, children }: { title: string; tone?: SheetTone; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const closeRef = useRef(close);
  useLayoutEffect(() => { closeRef.current = close; }, [close]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
    titleRef.current?.focus();
    // The content fills the dialog, so only a press that starts and ends on the backdrop lands on it.
    let began = false;
    const down = (event: PointerEvent) => { began = event.target === dialog; };
    const click = (event: MouseEvent) => { if (began && event.target === dialog) closeRef.current(); };
    dialog.addEventListener("pointerdown", down);
    dialog.addEventListener("click", click);
    return () => {
      dialog.removeEventListener("pointerdown", down);
      dialog.removeEventListener("click", click);
      if (typeof dialog.close === "function") dialog.close();
      queueMicrotask(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-look="red-field"] h1')?.focus(); });
    };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); close(); }}
      className={cn("rf-sheet m-auto mb-[calc(1rem+env(safe-area-inset-bottom))] w-[calc(100%-2rem)] max-w-[28rem] overflow-hidden rounded-[28px] p-0 text-(--rf-ink) lg:mb-auto", SHEET_TONES[tone])}>
      <div className="flex max-h-[80dvh] flex-col overflow-y-auto p-6">
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="rf-display text-3xl font-bold tracking-tight wrap-anywhere">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
