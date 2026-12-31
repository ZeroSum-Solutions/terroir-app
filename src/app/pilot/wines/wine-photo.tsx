import type { WineStyle } from "@/domains/pilot/wines/port";
import { Bottle, photoFor } from "../red-field/bottle";

const COLOURS = { red: "red", white: "white", rose: "rose", sparkling: "sparkling", dessert: "white", fortified: "red" } as const satisfies Record<WineStyle, string>;

/** A bottle that stands for the style, never a picture of the named wine. Without a style there is none to show. */
export function StyleBottle({ style, id, className, eager }: { style: WineStyle | null; id: string; className?: string; eager?: boolean }) {
  return style === null ? null : <Bottle photo={photoFor(COLOURS[style], id)} className={className} eager={eager} />;
}
