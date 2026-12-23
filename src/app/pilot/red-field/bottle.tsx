import Image, { type StaticImageData } from "next/image";
import type { TourColour } from "../tour/types";
import red from "./media/red.webp";
import red2 from "./media/red2.webp";
import rose from "./media/rose.webp";
import sparkling from "./media/sparkling.webp";
import roseCut from "./media/rose-cutout.webp";
import sparklingCut from "./media/sparkling-cutout.webp";
import whiteCut from "./media/white-cutout.webp";
import white from "./media/white.webp";

const PHOTOS: Record<TourColour, readonly StaticImageData[]> = { red: [red, red2], white: [white], rose: [rose], sparkling: [sparkling] };

const CUTOUTS: Partial<Record<TourColour, StaticImageData>> = { white: whiteCut, rose: roseCut, sparkling: sparklingCut };
/** A bottle with its background removed, for the colours that a red field would hide. */
export const cutoutFor = (colour: TourColour): StaticImageData | undefined => CUTOUTS[colour];

/** The same wine always gets the same bottle. */
export function photoFor(colour: TourColour, id: string): StaticImageData {
  const photos = PHOTOS[colour];
  return photos[[...id].reduce((total, letter) => total + letter.charCodeAt(0), 0) % photos.length];
}

/**
 * An unbranded bottle for a wine colour. It stands for the kind of wine and is
 * never a picture of the named wine, so it carries no alt text. The white
 * studio background drops out when a parent multiplies it onto the field.
 */
export function Bottle({ photo, className, eager = false }: { photo: StaticImageData; className?: string; eager?: boolean }) {
  return <Image src={photo} alt="" unoptimized draggable={false} loading={eager ? "eager" : "lazy"} className={className} />;
}
