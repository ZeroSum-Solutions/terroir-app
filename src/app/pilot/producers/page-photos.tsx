"use client";

import { useLayoutEffect, type FocusEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { AttachedPhotos, ShownPhotos } from "@/domains/pilot/media/port";
import { PhotoPicker } from "../media/photo-picker";
import { RISK_NOTICE } from "../people/form-parts";

/** What the picker last said. Undefined before it says anything: then the photos are as they were opened. */
export type Picked = AttachedPhotos | null | undefined;
type Some = readonly { mediaId: string }[];

const told = (photos: readonly { mediaId: string; description: string | null }[]) => JSON.stringify(photos.map(({ mediaId, description }) => [mediaId, description]));
export const samePhotos = (some: ShownPhotos, others: ShownPhotos) => told(some) === told(others);
/** Whether there is something to save. A photo that isn't ready yet counts too. */
export const hasOtherPhotos = (picked: Picked, opened: ShownPhotos) => picked !== undefined && (picked === null || told(picked.photos) !== told(opened));
/** The ids of those that the others don't have. */
export const missingFrom = (others: Some, some: Some) => some.map(({ mediaId }) => mediaId).filter((mediaId) => !others.some((photo) => photo.mediaId === mediaId));

/** What keeps the photos from being saved, or what a save does that can't be undone. */
function notice(picked: Picked, opened: ShownPhotos, lost: readonly string[], spent: readonly string[]): { line: string; isDeletion: boolean } | null {
  if (!picked) return null;
  const named = (ids: readonly string[]) => picked.photos.flatMap(({ mediaId }, index) => (ids.includes(mediaId) ? [`photo ${index + 1}`] : []));
  const say = (places: string[], one: string, more: string) => {
    const names = places.length === 1 ? places[0] : `${places.slice(0, -1).join(", ")} and ${places.at(-1)}`;
    return { line: `P${names.slice(1)} ${places.length === 1 ? one : more}`, isDeletion: false };
  };
  const away = named(lost), stale = named(spent);
  if (away.length > 0) return say(away, "isn’t available now. Remove it, then save.", "aren’t available now. Remove them, then save.");
  if (stale.length > 0) return say(stale, "is new and isn’t available any more. Remove it and add it again.", "are new, and at least one of them isn’t available any more. Remove them and add them again.");
  const removed = missingFrom(picked.photos, opened).filter((mediaId) => !lost.includes(mediaId)).length;
  return removed === 0 ? null : { line: `When you save, ${removed === 1 ? "the photo" : `the ${removed} photos`} you removed will be deleted for good.`, isDeletion: true };
}

/** The photos in the form of a page. Give it a new `key` when the photos start over. */
export function PagePhotos({ accountId, opened, picked, lost, spent, problem, disabled, onChange, onInside, onPutBack }: {
  accountId: string; opened: ShownPhotos; picked: Picked;
  /** Opened photos that a save was refused for. */ lost: readonly string[]; /** New ones, when one of them was the reason. */ spent: readonly string[];
  problem: string | null | undefined; disabled: boolean; onChange: (photos: AttachedPhotos | null) => void;
  /** Whether the person is at the photos. They keep their place then, whatever somebody else saves. */ onInside: (isInside: boolean) => void;
  onPutBack: () => void;
}) {
  // While nothing can be saved, a line about the next save says something that isn't true.
  const told = disabled ? null : notice(picked, opened, lost, spent);
  useLayoutEffect(() => () => onInside(false), [onInside]);
  function leave(event: FocusEvent<HTMLFieldSetElement>) {
    // The window itself, or the list of files, can take the focus for a moment. The field still has it then.
    const at = event.currentTarget;
    if (!at.contains(event.relatedTarget) && !at.contains(document.activeElement)) onInside(false);
  }
  function putBack(event: MouseEvent<HTMLButtonElement>) {
    const { form } = event.currentTarget;
    flushSync(onPutBack);
    (form?.elements.namedItem("photos") as HTMLElement | null)?.focus();
  }
  return (
    // Its name lets the form give it the focus, as it does with a field that is wrong.
    <fieldset name="photos" aria-label="The photos of this page" tabIndex={-1} onFocus={() => onInside(true)} onBlur={leave} className="grid min-w-0 gap-sm outline-none">
      {problem ? <p role="alert" className={RISK_NOTICE}>{problem}</p> : null}
      <PhotoPicker accountId={accountId} opened={opened} onChange={onChange} disabled={disabled} />
      <div className="grid justify-items-start gap-xs">
        <p role="status" className="text-control">{told?.line}</p>
        {told?.isDeletion ? <PressButton onClick={putBack}>Undo my photo changes</PressButton> : null}
      </div>
      <p className="text-control text-ink-soft">Everyone who opens the page sees its photos. Nobody outside your team is told who added them, but one that you also show as yourself can tell. If you delete your account, yours go too.</p>
    </fieldset>
  );
}
