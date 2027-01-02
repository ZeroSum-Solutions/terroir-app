"use client";

import { useRef, type MouseEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { AttachedPhotos, ShownPhotos } from "@/domains/pilot/media/port";
import { PhotoPicker } from "../media/photo-picker";
import { RISK_NOTICE } from "../people/form-parts";
import { useIsAt } from "./use-is-at";
import type { usePagePhotos } from "./use-page-photos";

type Photos = Pick<ReturnType<typeof usePagePhotos>, "picked" | "lost" | "spent" | "deletes">;

/** Which photos keep the page from being saved, and what to do about them. */
function inTheWay({ picked, lost, spent }: Photos): string | null {
  const say = (ids: readonly string[], one: string, more: string) => {
    const places = picked?.photos.flatMap(({ mediaId }, index) => (ids.includes(mediaId) ? [`photo ${index + 1}`] : [])) ?? [];
    if (places.length === 0) return null;
    const names = places.length === 1 ? places[0] : `${places.slice(0, -1).join(", ")} and ${places.at(-1)}`;
    return `P${names.slice(1)} ${places.length === 1 ? one : more}`;
  };
  return say(lost, "isn’t available now. Remove it, then save.", "aren’t available now. Remove them, then save.")
    ?? say(spent, "is new and isn’t available any more. Remove it and add it again.", "are new, and at least one of them isn’t available any more. Remove them and add them again.");
}

/** The photos in the form of a page. Give it a new `key` when the photos start over. */
export function PagePhotos({ accountId, opened, photos, problem, disabled, onChange, onIsAt, onPutBack }: {
  accountId: string; opened: ShownPhotos; photos: Photos; problem: string | null | undefined; disabled: boolean; onChange: (photos: AttachedPhotos | null) => void;
  /** Whether the person is at the photos. They keep their place then, whatever somebody else saves. */ onIsAt: (isAt: boolean) => void;
  onPutBack: () => void;
}) {
  const part = useRef<HTMLFieldSetElement>(null);
  useIsAt(part, onIsAt);
  // While nothing can be saved, a line about the next save says something that isn't true.
  const lines = disabled ? [] : [
    inTheWay(photos), photos.deletes > 0 && `When you save, ${photos.deletes === 1 ? "the photo" : `the ${photos.deletes} photos`} you removed will be deleted for good.`,
  ].filter(Boolean);
  function putBack(event: MouseEvent<HTMLButtonElement>) {
    const { form } = event.currentTarget;
    flushSync(onPutBack);
    (form?.elements.namedItem("photos") as HTMLElement | null)?.focus();
  }
  return (
    // Its name lets the form give it the focus, as it does with a field that is wrong.
    <fieldset ref={part} name="photos" aria-label="The photos of this page" tabIndex={-1} className="grid min-w-0 gap-sm outline-none">
      {problem ? <p role="alert" className={RISK_NOTICE}>{problem}</p> : null}
      <PhotoPicker accountId={accountId} opened={opened} onChange={onChange} disabled={disabled} />
      <div className="grid justify-items-start gap-xs">
        <p role="status" className="text-control">{lines.join(" ")}</p>
        {!disabled && photos.deletes > 0 ? <PressButton onClick={putBack}>Undo my photo changes</PressButton> : null}
      </div>
      <p className="text-control text-ink-soft">Everyone who opens the page sees its photos. Nobody outside your team is told who added them, but one that you also show as yourself can tell. If you delete your account, yours go too.</p>
    </fieldset>
  );
}
