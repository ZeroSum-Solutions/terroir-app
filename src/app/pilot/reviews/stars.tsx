"use client";

import { Star } from "lucide-react";
import { useRef, type PointerEvent, type Ref } from "react";

import styles from "./reviews.module.css";
import { starsWords } from "./reviews-words";

const FIVE = [1, 2, 3, 4, 5];
function Drawn({ halfStars }: { halfStars: number }) {
  return (
    <span aria-hidden="true" className={styles.stars}>
      <span className={styles.empty}>{FIVE.map((n) => <Star key={n} strokeWidth={1.5} />)}</span>
      <span className={styles.full} style={{ width: `${halfStars * 10}%` }}>{FIVE.map((n) => <Star key={n} strokeWidth={1.5} fill="currentColor" />)}</span>
    </span>
  );
}

/** Drawn to the half star, and read out as "4.5 of 5 stars". */
export function Stars({ halfStars }: { halfStars: number }) {
  return <span role="img" aria-label={starsWords(halfStars)} className={styles.shown}><Drawn halfStars={halfStars} /></span>;
}

/** The left half of a star is half of it. One star is the least. `along` goes from 0 to 1. */
export const starsAt = (along: number) => Math.min(10, Math.max(2, Math.ceil(along * 10)));

/** Pressed, dragged, or changed with the arrow keys. Nothing is chosen for the person: null until they do. */
export function StarField({ id, value, disabled, problem, fieldRef, onChange }: {
  id: string; value: number | null; disabled: boolean; problem: string | null; fieldRef: Ref<HTMLInputElement>; onChange: (halfStars: number) => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  function point(event: PointerEvent) {
    if (disabled || !box.current || (event.type === "pointermove" && event.buttons === 0)) return;
    const { left, width } = box.current.getBoundingClientRect();
    if (width > 0) onChange(starsAt((event.clientX - left) / width));
  }
  return (
    <div className="grid justify-items-start gap-xs">
      <label htmlFor={id} className="text-control font-semibold">Your stars</label>
      <div className="flex flex-wrap items-center gap-sm">
        <span ref={box} className={styles.picker} data-disabled={disabled || undefined} onPointerDown={point} onPointerMove={point}>
          <Drawn halfStars={value ?? 0} />
          <input id={id} ref={fieldRef} type="range" min={0} max={10} step={1} value={value ?? 0} disabled={disabled} className={styles.range}
            aria-valuetext={value === null ? "Not chosen yet" : starsWords(value)} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => onChange(Math.max(2, Number(event.target.value)))} />
        </span>
        <span aria-hidden="true" className="text-control text-ink-soft">{value === null ? "Press a star" : starsWords(value)}</span>
      </div>
      {problem ? <p id={`${id}-problem`} role="alert" className={styles.problem}>{problem}</p> : null}
    </div>
  );
}
