"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { wineWords } from "@/domains/pilot/wines/port";

import { wineAddress } from "../../wines/wines-api";
import { goOnHere, lessonHref } from "../learn-parts";
import styles from "../learn.module.css";
import type { Base, Wine } from "./lesson-draft";
import { AskFirst } from "./write-parts";

/**
 * A newer version came out in the meantime. The person sees what changed before their words take its place. `own`: it may be what
 * they sent themselves, before an answer was lost.
 */
export function Newer({ lesson, base, own, onGoOn }: { lesson: Base; base: number; own: boolean; onGoOn: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => goOnHere(place.current, { far: true }), []);
  return (
    <div ref={place} tabIndex={-1} role="alert" className="grid justify-items-start gap-sm rounded-md border border-rule-strong p-md text-control outline-none">
      <p className="font-semibold">Version {lesson.version} came out while you were writing.{!own ? "" : lesson.version === base + 1 ? " It may be the one you sent." : " One of these changes may be the one you sent."}</p>
      <ul className="grid gap-xs wrap-anywhere">{lesson.changes.filter(({ version }) => version > base).map(({ version, note }) => <li key={version}><bdi>{note}</bdi></li>)}</ul>
      <a href={lessonHref(lesson.lessonId)} target="_blank" rel="noopener" className={styles.source}>Read it<span className="sr-only"> (opens in a new tab)</span></a>
      <p>Your words would take its place, so add what you want to keep from it first.</p>
      <PressButton onClick={onGoOn}>Go on with my words</PressButton>
    </div>
  );
}

/**
 * The wines of a lesson. One that is taken off can be put back until the version is published, unless the lesson is `full`. `shown`
 * is what the lesson has now, null when that says nothing. A page that was merged has another id, and may have another name.
 */
export function Wines({ wines, shown, full, busy, onSwitch }: { wines: Wine[]; shown: Base["wines"] | null; full: boolean; busy: boolean; onSwitch: (wine: Wine) => void }) {
  if (wines.length === 0) return null;
  return (
    <ul className="grid gap-xs">
      {wines.map((wine) => {
        const { words } = wine, press = wine.off ? "Put back" : "Take off";
        const gone = shown !== null && !wine.added && !shown.some((one) => (one.wineId === wine.wineId && one.editionId === wine.editionId) || wineWords(one) === words);
        return (
          <li key={`${wine.wineId} ${wine.editionId}`} className="flex flex-wrap items-center justify-between gap-sm text-control">
            <span className="min-w-0 wrap-anywhere"><a href={wineAddress(wine)} target="_blank" rel="noopener" className={`${styles.source} focus-ring`}><span dir="auto">{words}</span><span className="sr-only"> (opens in a new tab)</span></a>{wine.off ? <span className="block text-ink-soft">Taken off</span> : gone ? <span className="block text-risk-ink">The lesson doesn’t show it under this name any more.</span> : null}</span>
            <PressButton size="sm" disabled={busy || (full && wine.off)} aria-label={`${press} ${words}`} onClick={() => onSwitch(wine)}>{press}</PressButton>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A group of `count` parts. The writer goes on in a part they add, and at the title after one they take out. `sheet`: the button for
 * more opens one. It names that button, which gets the focus back, and the title, for when the button went with the last that fits.
 */
export function Parts({ title, hint, count, more, full = false, busy, sheet, onMore, children }: {
  title: string; hint?: string; count: number; more: string; full?: boolean; busy: boolean; sheet?: { opener: RefObject<HTMLButtonElement | null>; title: RefObject<HTMLHeadingElement | null> }; onMore: () => void; children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLHeadingElement>(null);
  const heading = sheet?.title ?? own;
  const had = useRef(count);
  useEffect(() => {
    if (count > had.current) list.current?.querySelector<HTMLElement>("fieldset:last-of-type input")?.focus();
    if (count < had.current) heading.current?.focus();
    had.current = count;
  }, [count, heading]);
  return (
    <section className="grid gap-md border-t border-rule pt-md">
      <div>
        <h3 ref={heading} tabIndex={-1} className="font-serif text-subheading font-bold outline-none">{title}</h3>
        {hint ? <p className="text-control text-ink-soft">{hint}</p> : null}
      </div>
      <div ref={list} className="grid gap-lg empty:hidden">{children}</div>
      {full ? <p className="text-control text-ink-soft">That is as many as a lesson can have.</p>
        : <PressButton ref={sheet?.opener} aria-haspopup={sheet && "dialog"} className="justify-self-start" disabled={busy} onClick={onMore}>{more}</PressButton>}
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
      {onRemove === null ? null : filled ? <div><AskFirst label={label} question={`Take out this ${kind} and the words in it? You can’t undo this.`} yes="Take it out" no="Keep it" busy={busy} onYes={onRemove} /></div>
        : <PressButton className="justify-self-start" disabled={busy} onClick={onRemove}>{label}</PressButton>}
    </fieldset>
  );
}
