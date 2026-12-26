import type { ComponentType } from "react";
import type { ShownPhoto } from "./photo";

export type PhotoPickerProps = {
  /**
   * The photos on the item so far, in order. The screen that shows the picker keeps them, and sends each one's `mediaId`
   * and `description` with the item: that is `AttachedPhotos`, which refuses the size.
   */
  photos: readonly ShownPhoto[];
  /** Called with the whole new list, stored photos only. A description left blank is null, never an empty text. */
  onChange: (photos: ShownPhoto[]) => void;
  /** True while a photo is on its way. The screen must not save then, or the item would go without it. */
  onUploading: (uploading: boolean) => void;
  /** The most photos this item may carry, `MEDIA_MAX_PER_ITEM` or fewer. */
  max: number;
  /** The signed-in account the page was read for. */
  accountId: string;
  /** True while the screen is saving. */
  disabled?: boolean;
};

/** Adds, describes, orders and removes the photos of what the screen is writing. Shows nothing until this lane builds it. */
export const PhotoPicker: ComponentType<PhotoPickerProps> = () => null;
