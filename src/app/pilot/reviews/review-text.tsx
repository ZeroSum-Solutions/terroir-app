"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";

import styles from "./reviews.module.css";

/**
 * What somebody typed, as plain text. It starts with at most 30 lines, so that one review of blank lines can't fill the page, and a button opens the
 * rest when there is more. A screen reader gets all of it from the start.
 */
export function ReviewText({ text, className }: { text: string; className: string }) {
  const words = useRef<HTMLParagraphElement>(null), button = useRef<HTMLButtonElement>(null), place = useRef(0);
  const [isCut, setIsCut] = useState(false);
  /** Null until the first press. After one the button stays, also when a wider screen has room for all of it: it may hold the focus. */
  const [isOpen, setIsOpen] = useState<boolean | null>(null);

  useEffect(() => {
    const box = words.current;
    if (!box || isOpen) return;
    const measure = () => setIsCut(box.scrollHeight > box.clientHeight + 1);
    // It also tells the first size, and the one after its `details` was opened.
    const sizes = new ResizeObserver(measure);
    sizes.observe(box);
    // A font that arrives late can make more lines in a box that is full already, and that changes no size.
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      sizes.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    // Opened: Chromium holds what stands below the words still, and that would put the reader at their end.
    if (isOpen) window.scrollTo(0, place.current);
    if (isOpen !== false || !button.current) return;
    // Closed: hundreds of lines above the button went, and not every browser moves the page along.
    const { top, bottom } = button.current.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) button.current.scrollIntoView({ block: "center" });
  }, [isOpen]);

  return (
    <>
      <p ref={words} dir="auto" className={cn(styles.words, !isOpen && styles.start, className)}>{text}</p>
      {isCut || isOpen !== null ? <PressButton ref={button} size="sm" onClick={() => { place.current = window.scrollY; setIsOpen(!isOpen); }}>{isOpen ? "Show less" : "Show all"}</PressButton> : null}
    </>
  );
}
