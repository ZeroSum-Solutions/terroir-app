import Image, { type StaticImageData } from "next/image";
import type { TourColour } from "../sample/types";
import red from "./media/red.webp";
import red2 from "./media/red2.webp";
import rose from "./media/rose.webp";
import sparkling from "./media/sparkling.webp";
import white from "./media/white.webp";
import white2 from "./media/white2.webp";

const PHOTOS: Record<TourColour, readonly StaticImageData[]> = { red: [red, red2], white: [white, white2], rose: [rose], sparkling: [sparkling] };

/** One of each, standing for a cellar as a whole. They name no wine. */
export const SHELF: readonly StaticImageData[] = [red, white, red2, rose, sparkling];
/** Five bottles side by side fit this height at every width: beside a column from 1024px, across the screen below it. */
export const SHELF_HEIGHT = "h-[min(25svh,56vw)] w-auto max-w-none lg:h-[min(54svh,calc((100vw-42rem)*0.6),29rem)] [@media(max-height:640px)]:h-[min(17svh,56vw)]";

/** The same wine always gets the same bottle. */
export function photoFor(colour: TourColour, id: string): StaticImageData {
  const photos = PHOTOS[colour];
  return photos[[...id].reduce((total, letter) => total + letter.charCodeAt(0), 0) % photos.length];
}

/**
 * An invented bottle for a wine colour, with a transparent ground. It stands
 * for the kind of wine and is never a picture of the named wine, so it carries
 * no alt text.
 */
export function Bottle({ photo, className, eager = false }: { photo: StaticImageData; className?: string; eager?: boolean }) {
  return <Image src={photo} alt="" unoptimized draggable={false} loading={eager ? "eager" : "lazy"} className={className} />;
}
