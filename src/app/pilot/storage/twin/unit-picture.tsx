"use client";

import { Box, Image as ImageIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StorageRead } from "@/domains/pilot/storage/port";
import type { Opening } from "../slot-grid";
import { PhotoWithSlots, type UnitPhoto } from "../unit/photo-stage";

const LazyCellarTwinView = dynamic(
  () => import("./cellar-twin-view").then((mod) => mod.CellarTwinView),
  { ssr: false, loading: () => <p role="status" className="text-control text-ink-soft">Loading 3D cutout twin…</p> },
);

type Opened = Pick<StorageRead<"unit">, "unit" | "bottles">;

/**
 * Drop-in picture surface for `/pilot/storage/unit`:
 *  - Defaults to `PhotoWithSlots` so existing 2D photo journeys and screen-reader flows remain unchanged.
 *  - Switches cleanly into the lazy-loaded WebGL2 Real-Photo 3D Cellar Cutout Twin, managing focus
 *    and invoking `onPressTwin` without stranding SlotMap's 2D photo-scroll state.
 */
export function UnitPicture({
  accountId,
  tenantId,
  opened,
  photo,
  lit,
  stale,
  old,
  onPress,
  onPressTwin,
  onGone,
}: {
  accountId: string;
  tenantId: string;
  opened: Opened;
  photo: UnitPhoto;
  lit: Opening | null;
  stale: boolean;
  old: boolean;
  onPress: (at: Opening) => void;
  onPressTwin: (at: Opening) => void;
  onGone: () => void;
}) {
  const [mode, setMode] = useState<"photo" | "twin">("photo");
  const [webglFailed, setWebglFailed] = useState(false);
  const switchRef = useRef<HTMLButtonElement>(null);
  const switched = useRef(false);
  const canOpenTwin = photo.corners !== null && !webglFailed;

  useEffect(() => {
    if (!switched.current) return;
    switched.current = false;
    switchRef.current?.focus({ preventScroll: true });
  }, [mode]);

  if (mode === "twin" && canOpenTwin) {
    return (
      <div className="grid gap-sm">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <p className="text-control text-ink-soft">
            Real-photo 3D cutout twin — orbit, pull bottles forward, open cases, or tap barrels.
          </p>
          <PressButton
            ref={switchRef}
            size="sm"
            onClick={() => { switched.current = true; setMode("photo"); }}
          >
            <ImageIcon size={15} aria-hidden="true" />
            <span>2D photo</span>
          </PressButton>
        </div>
        <LazyCellarTwinView
          accountId={accountId}
          tenantId={tenantId}
          opened={opened}
          photo={photo}
          lit={lit}
          stale={stale}
          old={old}
          onPressOpening={onPressTwin}
          onFallbackToPhoto={() => {
            switched.current = true;
            setWebglFailed(true);
            setMode("photo");
          }}
        />
      </div>
    );
  }

  return (
    <div className="grid gap-sm">
      <PhotoWithSlots opened={opened} photo={photo} lit={lit} onPress={onPress} onGone={onGone} />
      {canOpenTwin ? (
        <div className="flex flex-wrap items-center gap-sm">
          <PressButton
            ref={switchRef}
            size="sm"
            onClick={() => { switched.current = true; onGone(); setMode("twin"); }}
          >
            <Box size={15} aria-hidden="true" />
            <span>Open 3D cutout twin</span>
          </PressButton>
        </div>
      ) : null}
    </div>
  );
}
