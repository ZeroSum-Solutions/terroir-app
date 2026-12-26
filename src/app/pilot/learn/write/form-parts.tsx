"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { AskFirst } from "./write-parts";

/** A group of `count` parts. The writer goes on in a part they add, and at the title after one they take out. */
export function Parts({ title, hint, count, more, full = false, busy, onMore, children }: {
  title: string; hint?: string; count: number; more?: string; full?: boolean; busy: boolean; onMore?: () => void; children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const had = useRef(count);
  useEffect(() => {
    if (count > had.current) list.current?.querySelector<HTMLElement>("fieldset:last-of-type input")?.focus();
    if (count < had.current) heading.current?.focus();
    had.current = count;
  }, [count]);
  return (
    <section className="grid gap-md border-t border-rule pt-md">
      <div>
        <h3 ref={heading} tabIndex={-1} className="font-serif text-subheading font-bold outline-none">{title}</h3>
        {hint ? <p className="text-control text-ink-soft">{hint}</p> : null}
      </div>
      <div ref={list} className="grid gap-lg">{children}</div>
      {full ? <p className="text-control text-ink-soft">That is as many as a lesson can have.</p>
        : more ? <PressButton className="justify-self-start" disabled={busy} onClick={onMore}>{more}</PressButton> : null}
    </section>
  );
}

/** One part or one source. Taking out something with words in it asks first. `onRemove` is null for the only one. */
export function Part({ kind, number, filled, busy, onRemove, children }: { kind: "part" | "source"; number: number; filled: boolean; busy: boolean; onRemove: (() => void) | null; children: ReactNode }) {
  const label = `Take out ${kind} ${number}`;
  return (
    <fieldset className="grid min-w-0 gap-sm">
      <legend className="text-control font-semibold">{kind === "part" ? "Part" : "Source"} {number}</legend>
      {children}
      {onRemove === null ? null : filled ? <div><AskFirst label={label} question={`Take out this ${kind} and what you typed in it? You can’t undo this.`} yes="Take it out" no="Keep it" busy={busy} onYes={onRemove} /></div>
        : <PressButton className="justify-self-start" disabled={busy} onClick={onRemove}>{label}</PressButton>}
    </fieldset>
  );
}
