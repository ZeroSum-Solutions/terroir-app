"use client";

import { ArrowUp } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";

// Two clocks: the panel's size settles while its rise lifts a little past its seat.
const SIZE = { type: "spring", stiffness: 384, damping: 25.5 } as const;
const RISE = { type: "spring", stiffness: 635, damping: 32 } as const;
const CLOSE = { duration: 0.22, ease: [0.3, 0, 0, 1] } as const;

/** The one control that is always there. Ideas appear above it, and after it for the keyboard, only while it is in use. */
export function AskBar({ hint, ideas, onAsk }: { hint: string; ideas: string[]; onAsk: (question: string) => void }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLFormElement>(null);
  const ideasId = useId();
  const reduced = useTerroirReducedMotion();
  const ask = (question: string) => {
    if (!question.trim()) return;
    setText("");
    setOpen(false);
    field.current?.blur();
    onAsk(question.trim());
  };
  // Leaving the bar, or Escape from anywhere in it, puts the ideas away.
  useEffect(() => {
    const form = root.current;
    if (!form) return;
    const out = (event: FocusEvent) => { if (!form.contains(event.relatedTarget as Node | null)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); field.current?.blur(); } };
    form.addEventListener("focusout", out);
    form.addEventListener("keydown", key);
    return () => { form.removeEventListener("focusout", out); form.removeEventListener("keydown", key); };
  }, []);
  const submit = (event: FormEvent) => { event.preventDefault(); ask(text); };
  return (
    <>
      <AnimatePresence>
        {open ? <motion.div key="scrim" aria-hidden="true" className="fixed inset-0 z-30 bg-linear-to-t from-(--rf-field) from-40% to-transparent" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : 0.3 }} onClick={() => setOpen(false)} /> : null}
      </AnimatePresence>
      <form ref={root} onSubmit={submit} className="fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 mx-auto w-[calc(100%-2rem)] max-w-[34rem]">
        <div className="flex h-16 items-center gap-2 rounded-full border border-(--rf-edge) bg-(--rf-white) pl-5 pr-2 sm:pl-6 shadow-[0_10px_40px_rgb(0_0_0/0.10)] has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-(--rf-ink)">
          <input ref={field} value={text} onFocus={() => setOpen(true)} onChange={(event) => setText(event.target.value)} aria-label="Ask Terroir" aria-controls={open && !text ? ideasId : undefined} placeholder={hint} autoComplete="off" enterKeyHint="send"
            className="h-full min-w-0 flex-1 bg-transparent text-base sm:text-[17px] font-medium outline-none! placeholder:text-(--rf-soft) placeholder:opacity-100" />
          <button type="submit" aria-label="Ask" disabled={!text.trim()} className="grid size-12 shrink-0 place-items-center rounded-full bg-(--rf-ink) text-(--rf-white) transition motion-safe:active:scale-95 disabled:bg-(--rf-field) disabled:text-(--rf-soft)">
            <ArrowUp size={22} strokeWidth={2.25} aria-hidden="true" />
          </button>
        </div>
        <AnimatePresence>
          {open && !text ? <motion.ul key="ideas" id={ideasId} aria-label="Ideas to ask" className="rf-scroll absolute inset-x-0 bottom-full mb-2 max-h-[45dvh] origin-bottom overflow-y-auto rounded-[28px] bg-(--rf-white) p-2 shadow-[0_10px_40px_rgb(0_0_0/0.10)]"
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12, transition: CLOSE }}
            transition={reduced ? { duration: 0.12 } : { scale: SIZE, y: RISE, opacity: { duration: 0.12 } }}>
            {ideas.map((idea) => <li key={idea}>
              {/* Keeping focus in the field stops the list closing under the finger. */}
              <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => ask(idea)}
                className="flex min-h-12 w-full items-center rounded-[20px] px-4 text-left text-[17px] font-medium transition hover:bg-(--rf-field) active:bg-(--rf-field)">{idea}</button>
            </li>)}
          </motion.ul> : null}
        </AnimatePresence>
      </form>
    </>
  );
}
