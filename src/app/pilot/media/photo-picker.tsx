import type { ComponentType } from "react";
import type { AttachedPhotos, ShownPhotos } from "@/domains/pilot/media/port";

export type PhotoPickerProps = {
  /** The signed-in account the page was read for. */
  accountId: string;
  /** The item's photos when the page opened, and none for a new item. The picker keeps the list from there. */
  opened: ShownPhotos;
  /** The most photos this item may carry, when that is fewer than the port allows. */
  most?: number;
  /** What the screen sends with the item. Null while a photo is on its way: the screen must not save then, or the item would go without it. */
  onChange: (photos: AttachedPhotos | null) => void;
  /** True while the screen is saving. */
  disabled?: boolean;
};

/** Adds, describes, orders and removes the photos of what the screen is writing. Shows nothing until this lane builds it. */
export const PhotoPicker: ComponentType<PhotoPickerProps> = () => null;
