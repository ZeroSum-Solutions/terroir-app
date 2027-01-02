"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { PressButton } from "./press-button";

type Props = {
  text: string; /** The type and the colour, and how white space shows: `whitespace-pre-line` for most. */ className?: string;
  /** The reader opened or closed it. The page has its new height by then, and they are where they were. */ onTurn?: () => void;
  /** For a text in which a line means something by itself: what wraps is set in, so that no part of a long line looks like a line of its own. */ isByLine?: boolean;
  /** Names the words alone, without the button, for a field that they describe. */ id?: string;
};

/**
 * What somebody typed, as plain text. It starts with at most 30 lines, so that one text of blank lines can't fill the page, and a button opens the
 * rest when there is more. A screen reader gets all of it from the start. Another text starts closed again.
 */
export function WrittenText(props: Props) { return <Words key={props.text} {...props} />; }

/** What scrolls the words: what is in a sheet, or the page. Never the page behind a sheet, which may have room for all of it now. */
function scrollerOf(part: Element): Element {
  for (let at = part.parentElement; at && at !== document.body; at = at.parentElement) {
    if (at.matches("dialog") || (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY))) return at;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** Whether its middle can be seen: on the screen, in what its sheet shows, and not behind a bar. A key can press a button that can't. */
function isSeen(part: Element): boolean {
  const { left, top, width, height } = part.getBoundingClientRect();
  return part.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

function Words({ text, className, onTurn, isByLine = false, id }: Props) {
  const words = useRef<HTMLParagraphElement>(null), button = useRef<HTMLButtonElement>(null);
  /** What stays at its place on the screen while the words open or close. */
  const held = useRef<{ part: Element; top: number } | null>(null);
  const [isCut, setIsCut] = useState(false);
  /** Null until the first press. After one the button stays, also when a wider screen has room for all of it: it may hold the focus. */
  const [isOpen, setIsOpen] = useState<boolean | null>(null);

  // Before it is drawn, so that the button doesn't come a moment later and move what is below it.
  useLayoutEffect(() => {
    const box = words.current;
    if (!box) return;
    // Hidden, it has no height and says nothing: the page is hidden for a moment when its reader comes back to it, and must be as high after that.
    const measure = () => { if (box.clientHeight > 0) setIsCut(box.scrollHeight > box.clientHeight + 1); };
    measure();
    // Another width, or the first size of words in a `details` that was closed.
    const sizes = new ResizeObserver(measure);
    sizes.observe(box);
    // A font that arrives late can make more lines in a box that is full already, and that changes no size.
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      sizes.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, []);

  useLayoutEffect(() => {
    if (held.current === null) return;
    const { part, top } = held.current, page = scrollerOf(part), moved = part.getBoundingClientRect().top - top;
    held.current = null;
    page.scrollTop += moved;
    // Somebody who closes it from the middle of a long one goes on at its button.
    if (isOpen === false && button.current && !isSeen(button.current)) button.current.scrollIntoView({ block: "center" });
    onTurn?.();
  }, [isOpen, onTurn]);

  function turn() {
    // Opened, the reader goes on at the line they were on. Closed, all above the button goes, and the button stays under the finger. Who closes it
    // with a key may have the button far below the screen, and goes back to where they opened it.
    const part = isOpen && button.current && isSeen(button.current) ? button.current : words.current;
    if (part) held.current = { part, top: part.getBoundingClientRect().top };
    setIsOpen(!isOpen);
  }
  return (
    <div className="grid min-w-0 gap-xs">
      <p ref={words} id={id} dir="auto" className={cn(className, !isOpen && "line-clamp-[30]")}>{isByLine ? <ByLine text={text} /> : text}</p>
      {isCut || isOpen !== null ? <PressButton ref={button} size="sm" className="justify-self-start" onClick={turn}>{isOpen ? "Show less" : "Show all"}</PressButton> : null}
    </div>
  );
}

/**
 * Each line keeps its line break, and the blank lines after it, so that the words stay the same for whoever copies them. It is set in on both sides: a line that starts
 * with a mark from right to left would bring what wraps back to the left edge. The block around them is one, because a browser may count the lines of each block by itself.
 */
const ByLine = ({ text }: { text: string }) => (
  <span className="block">{(text.match(/[^\n]*\n+|[^\n]+$/g) ?? []).map((line, index) => <span key={index} dir="auto" className="block px-md -indent-md">{line}</span>)}</span>
);
