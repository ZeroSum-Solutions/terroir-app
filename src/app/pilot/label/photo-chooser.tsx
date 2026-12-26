import { useId, useLayoutEffect, useRef } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { MEDIA_UPLOAD_TYPES } from "@/domains/pilot/media/port";
import { cn } from "@/lib/utils";

const SOFT = "text-control text-ink-soft";
const OFF = "pointer-events-none border-rule text-ink-disabled [background:var(--t-surface-sunken)] [box-shadow:none] forced-colors:border-[GrayText] forced-colors:text-[GrayText]";

/** One photo at a time. It is sent as soon as it is chosen, and the words under it say so while it is read. */
export function PhotoChooser({ reading, onPhoto, onStop }: { reading: boolean; onPhoto: (photo: File) => void; onStop: () => void }) {
  const id = useId();
  const chooser = useRef<HTMLInputElement>(null);
  const onStopButton = useRef(false);
  // Stop goes with the answer. Whoever was on it goes on from the button beside it, and not from the top of the page.
  useLayoutEffect(() => {
    if (reading || !onStopButton.current) return;
    onStopButton.current = false;
    if (document.activeElement === document.body) chooser.current?.focus();
  }, [reading]);

  function choose(input: HTMLInputElement) {
    const photo = input.files?.[0];
    input.value = ""; // or the same photo could not be chosen again
    if (photo) onPhoto(photo);
  }
  return (
    <div className="grid justify-items-start gap-sm">
      <div className="flex flex-wrap gap-sm">
        <label className={cn(SECONDARY_LINK, "relative cursor-pointer", reading && OFF)}>
          Take or choose a photo
          <input ref={chooser} type="file" accept={MEDIA_UPLOAD_TYPES.join(",")} className="sr-only" aria-describedby={id} aria-disabled={reading || undefined}
            onClick={(event) => { if (reading) event.preventDefault(); }} onChange={(event) => choose(event.target)} />
        </label>
        {reading && <PressButton onClick={onStop} onFocus={() => { onStopButton.current = true; }} onBlur={() => { onStopButton.current = false; }}>Stop</PressButton>}
      </div>
      <p role="status" className="text-control">{reading ? "Reading the photo. Keep this page open, or type the words instead." : ""}</p>
      <p id={id} className={SOFT}>One label, close up. We read the photo once and don’t keep it. JPEG, PNG or WebP, up to 10 MB.</p>
    </div>
  );
}
