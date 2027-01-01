"use client";

import Image from "next/image";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Corners, StorageRead, StorageUnit } from "@/domains/pilot/storage/port";
import { cn } from "@/lib/utils";
import { Photo, photoSource } from "../../media/photo";
import { openingAt, placed, PHOTO_ONLY, spotsOn, WHOLE, type View } from "../photo-fit";
import type { Opening } from "../slot-grid";
import styles from "../storage.module.css";

export type UnitPhoto = NonNullable<StorageUnit["photo"]>;
type Opened = Pick<StorageRead<"unit">, "unit" | "bottles">;
const share = (part: number, of: number) => `${(part / of) * 100}%`;
/** Where the photo itself lies in a picture with room around it, as a style. */
export const photoIn = ({ left, top, right, bottom }: View) => ({ left: share(-left, right - left), top: share(-top, bottom - top), width: share(WHOLE, right - left), height: share(WHOLE, bottom - top) });

/**
 * The photo of a unit with as much room around it as `view` has, and what lies on it. It keeps its shape and fits in most of the screen's
 * height, so a point on it is a share of its width and height at every size. `onLost` comes when the photo can't be shown.
 */
export function PhotoStage({ photo, view, onLost, className, children, ...rest }: {
  photo: UnitPhoto; view: View; onLost: () => void; children: ReactNode; ref?: Ref<HTMLDivElement>;
} & Omit<ComponentProps<"div">, "children" | "style">) {
  const { mediaId, width, height, description } = photo;
  const [wide, high] = [view.right - view.left, view.bottom - view.top];
  const shape = (wide * width) / (high * height);
  return (
    <div {...rest} className={cn(styles.stage, className)} style={{ aspectRatio: shape, maxWidth: `calc(70dvh * ${shape})` }}>
      <Image
        unoptimized width={width} height={height} src={photoSource(mediaId)} alt={description ?? "Photo without a description"} referrerPolicy="no-referrer" draggable={false}
        onError={onLost} className={styles.fitted} style={photoIn(view)}
      />
      {children}
    </div>
  );
}

/** A ring on every opening, filled as far as there are bottles in it. The slots on the page say all of it in words, so a screen reader passes these by. */
export const Spots = memo(function Spots({ opened: { unit, bottles }, photo, corners, view = PHOTO_ONLY, lit = null }: { opened: Opened; photo: UnitPhoto; corners: Corners; view?: View; lit?: Opening | null }) {
  const inside = useMemo(() => {
    const many = new Map<string, number>();
    for (const { row, column } of bottles) many.set(`${row}/${column}`, (many.get(`${row}/${column}`) ?? 0) + 1);
    return many;
  }, [bottles]);
  return (
    <div aria-hidden="true" className={styles.spots}>
      {spotsOn(unit.rows, corners, photo.height / photo.width).map((spot) => {
        const at = `${spot.row}/${spot.column}`;
        const here = inside.get(at) ?? 0;
        return (
          <span
            key={at} data-spot={at} data-look={here === 0 ? "empty" : here < unit.rows[spot.row - 1].holds ? "part" : "full"} data-lit={(lit?.row === spot.row && lit.column === spot.column) || undefined}
            className={styles.spot} style={{ ...placed(spot, view), width: share(spot.size, view.right - view.left) }}
          />
        );
      })}
    </div>
  );
});

/**
 * The photo on the page of a unit, with the slots on it once somebody has fitted them. `lit` is where the bottle is that was looked for,
 * or that is being moved. A press on a slot is one on the same slot of the grid, which is the way there for the keyboard. `onGone` comes
 * when the person has scrolled the photo off the screen.
 */
export function PhotoWithSlots({ opened, photo, lit, onPress, onGone }: { opened: Opened; photo: UnitPhoto; lit: Opening | null; onPress: (at: Opening) => void; onGone: () => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const around = useRef<HTMLDivElement>(null);
  const { corners, description } = photo;
  const [fitted, lost] = [corners !== null, failed === photo.mediaId];
  const gone = useEffectEvent(onGone);
  useEffect(() => {
    if (!around.current || typeof IntersectionObserver === "undefined") return;
    // A page that is hidden for an account check has no height, and comes back as it was.
    const watch = new IntersectionObserver((seen) => { if (seen.every(({ isIntersecting, boundingClientRect }) => !isIntersecting && boundingClientRect.height > 0)) gone(); });
    watch.observe(around.current);
    return () => watch.disconnect();
  }, [fitted]);
  if (corners === null) return <Photo photo={photo} />;
  function press({ currentTarget, clientX, clientY, detail }: MouseEvent<HTMLDivElement>) {
    // One without a pointer, as a screen reader can send it, has no place on the photo.
    if (detail === 0) return;
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    const at = openingAt(opened.unit.rows, corners!, { x: ((clientX - left) / width) * WHOLE, y: ((clientY - top) / height) * WHOLE });
    if (at) onPress(at);
  }
  // "Try again" goes away with the press, so the focus goes to what is around it, and a screen reader hears what became of the photo.
  return (
    <div ref={around} tabIndex={-1} className={cn("grid gap-sm outline-none", lost && "justify-items-start rounded-card bg-surface-sunken p-md")}>
      <p aria-live="polite" className="wrap-anywhere text-control text-ink-soft">{lost ? `This photo can’t be shown right now.${description ? ` ${description}` : ""}` : "These are the same slots. You can press them here too."}</p>
      {lost ? <PressButton size="sm" onClick={() => { around.current?.focus({ preventScroll: true }); setFailed(null); }}>Try again</PressButton> : (
        <PhotoStage photo={photo} view={PHOTO_ONLY} onLost={() => setFailed(photo.mediaId)} className="cursor-pointer overflow-hidden rounded-card" onClick={press}>
          <Spots opened={opened} photo={photo} corners={corners} lit={lit} />
        </PhotoStage>
      )}
    </div>
  );
}
