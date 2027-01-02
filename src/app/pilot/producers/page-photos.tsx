"use client";

import type { AttachedPhotos, ShownPhotos } from "@/domains/pilot/media/port";
import { PhotoPicker } from "../media/photo-picker";
import { RISK_NOTICE } from "../people/form-parts";

/** What the picker last said. Undefined before it says anything: then the photos are as they were opened. */
export type Picked = AttachedPhotos | null | undefined;

const told = (photos: readonly { mediaId: string; description: string | null }[]) => JSON.stringify(photos.map(({ mediaId, description }) => [mediaId, description]));
export const samePhotos = (some: ShownPhotos, others: ShownPhotos) => told(some) === told(others);
/** Whether there is something to save. A photo that isn't ready yet counts too. */
export const hasOtherPhotos = (picked: Picked, opened: ShownPhotos) => picked !== undefined && (picked === null || told(picked.photos) !== told(opened));

/** What a save does that can't be undone, or why it can't be done. */
function notice(picked: Picked, opened: ShownPhotos, newest: ShownPhotos | null): string | null {
  if (!picked) return null;
  const isOn = (photos: readonly { mediaId: string }[], mediaId: string) => photos.some((photo) => photo.mediaId === mediaId);
  const gone = newest === null ? [] : picked.photos.flatMap(({ mediaId }, index) => (isOn(opened, mediaId) && !isOn(newest, mediaId) ? [index + 1] : []));
  if (gone.length > 0) return `${gone.map((place) => `Photo ${place}`).join(", ")} can’t be used any more. Remove ${gone.length === 1 ? "it" : "them"}, then save.`;
  const removed = opened.filter(({ mediaId }) => !isOn(picked.photos, mediaId) && (newest === null || isOn(newest, mediaId))).length;
  return removed === 0 ? null : `When you save, ${removed === 1 ? "the photo" : `the ${removed} photos`} you removed will be deleted for good.`;
}

/** The photos in the form of a page. Give it a new `key` when the form starts over. */
export function PagePhotos({ accountId, opened, picked, newest, problem, disabled, onChange }: {
  accountId: string; opened: ShownPhotos; picked: Picked; /** What is on the page now, once a save was refused for a photo. */ newest: ShownPhotos | null;
  problem: string | null | undefined; disabled: boolean; onChange: (photos: AttachedPhotos | null) => void;
}) {
  const line = notice(picked, opened, newest);
  return (
    // Its name lets the form give it the focus, as it does with a field that is wrong.
    <fieldset name="photos" aria-label="The photos of this page" tabIndex={-1} className="grid min-w-0 gap-sm outline-none">
      <PhotoPicker accountId={accountId} opened={opened} onChange={onChange} disabled={disabled} />
      <p className="text-control text-ink-soft">Everyone who opens the page sees its photos. Nobody outside your team is told who added them, but one that you also show as yourself can tell. If you delete your account, yours go too.</p>
      {line ? <p className="text-control">{line}</p> : null}
      {problem && picked === null ? <p role="alert" className={RISK_NOTICE}>{problem}</p> : null}
    </fieldset>
  );
}
