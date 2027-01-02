"use client";

import { PhotoPicker } from "../media/photo-picker";
import type { PostDraft } from "./post-form";

/** The photos of a post that is being written. The picker keeps the list itself, so it starts anew with each draft. Whoever keeps the draft keeps this too, or the photos go. */
export function DraftPhotos({ draft: { round, photos, setPhotos, writing }, accountId }: { draft: PostDraft; accountId: string }) {
  return (
    <PhotoPicker key={round} accountId={accountId} opened={[]} disabled={writing.isFixed} onChange={(value) => {
      if (JSON.stringify(value) === JSON.stringify(photos)) return;
      writing.forget();
      setPhotos(value);
    }} />
  );
}
