"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { useSettledPress } from "../safety/settled-press";
import type { Command, ResultOf } from "./clubs-api";
import { CommandButton } from "./command-button";
import type { ClubsSender } from "./use-clubs-command";

/** A button for what can't be taken back. It says what that means and asks, and the second press does it. */
export function AskFirst<C extends Command>({ sender, command, press, about, yes, no, working, size, label, onAsk, onDone }: {
  sender: ClubsSender; command: C; press: string; /** The question, and what can't be undone. */ about: string; yes: string; no: string; /** The words while it is on its way. */ working?: string; size?: "sm";
  /** Which row it is about, for a screen reader. */ label?: string; /** Reads the page again, so that the question speaks of it as it is. */ onAsk?: () => void; onDone: (result: ResultOf<C>) => void;
}) {
  const [isOpen, setIsOpen] = useState(false), root = useRef<HTMLDivElement>(null), isBack = useRef(false);
  const settledPress = useSettledPress(isOpen), named = (words: string) => (label ? `${words}: ${label}` : undefined);
  useEffect(() => {
    if (isOpen) root.current?.querySelector("p")?.focus();
    else if (isBack.current) root.current?.querySelector("button")?.focus();
    isBack.current = false;
  }, [isOpen]);
  // Both answers, and not only the question, so that a small phone doesn't hide one of them behind the tab bar.
  const { problem } = sender;
  useEffect(() => { if (isOpen) root.current?.scrollIntoView?.({ block: "nearest" }); }, [isOpen, problem]);
  return (
    <div ref={root} onClickCapture={settledPress} className={isOpen ? "basis-full" : undefined}>
      {isOpen ? (
        <div role="group" aria-label={named(press) ?? press} className="grid gap-sm">
          <p tabIndex={-1} className="text-control focus-ring">{about}</p>
          <div className="flex flex-wrap gap-xs">
            {/* First what changes nothing, because it stands where the button was that opened the question. */}
            <PressButton size={size} disabled={sender.busy !== null} onClick={() => { isBack.current = true; setIsOpen(false); sender.forget(); }}>{no}</PressButton>
            <CommandButton size={size} tone="danger" sender={sender} command={command} working={working} onDone={(result) => { setIsOpen(false); onDone(result); }}>{yes}</CommandButton>
          </div>
        </div>
      ) : <PressButton size={size} disabled={sender.busy !== null} aria-label={named(press)} onClick={() => { sender.forget(); setIsOpen(true); onAsk?.(); }}>{press}</PressButton>}
    </div>
  );
}
