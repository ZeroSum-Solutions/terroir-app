import type { ComponentType } from "react";
import type { ShownPhotos } from "@/domains/pilot/media/port";

/** One photo as an item's own answer lists it: its id, what it shows and its size, so the page keeps the space. */
export type PhotoProps = { photo: ShownPhotos[number] };

/** One stored photo. The server decides on every read who may see it. Shows nothing until this lane builds it. */
export const Photo: ComponentType<PhotoProps> = () => null;
