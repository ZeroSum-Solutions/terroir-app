"use client";

import { motion } from "motion/react";
import Image, { type StaticImageData } from "next/image";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { Bottle } from "./bottle";
import darkWhite from "./media/dark-white.webp";
import { CountUp } from "./parts";

export type RackTile = { id: string; label: string; count: number | null; photos: StaticImageData[] };

/** Fields in the order the tiles use them; the pattern repeats when there are more than four. */
const FIELDS = ["bg-(--rf-red)", "bg-(--rf-ink) text-(--rf-white)", "bg-(--rf-white)", "bg-(--rf-pink)"];

/** A half-width tile is about 100px inside on the narrowest phone, so a longer number is set smaller. */
const numberSize = (count: number | null, field: number) => {
  const long = (count ?? 0).toLocaleString("en-US").length;
  if (field < 2) return long > 5 ? "text-5xl lg:text-7xl" : field === 0 ? "text-7xl lg:text-9xl" : "text-7xl";
  return long > 5 ? "text-3xl lg:text-5xl" : long > 2 ? "text-4xl lg:text-6xl" : "text-6xl lg:text-7xl";
};

export function RackTiles({ tiles, onOpen }: { tiles: RackTile[]; onOpen: (id: string) => void }) {
  const reduced = useTerroirReducedMotion();
  return (
    <ul className="mt-8 grid grid-cols-2 gap-3 lg:mt-14 lg:grid-cols-[2fr_1.3fr_1.1fr_1.1fr] lg:gap-4">
      {tiles.map((tile, index) => {
        const field = index % 4, wide = field < 2;
        // A long place name or a tile left alone on its row needs the full width on a phone.
        const alone = field === 2 && index === tiles.length - 1;
        return (
          <motion.li key={tile.id} className={wide || alone ? "col-span-2 lg:col-span-1" : ""} initial={reduced ? false : { y: 48, opacity: 0 }}
            whileInView={{ y: 0, opacity: 1 }} viewport={{ once: true, margin: "0px 0px -40px" }}
            transition={{ type: "spring", stiffness: 130, damping: 22, delay: field * 0.08 }}>
            <button type="button" onClick={() => onOpen(tile.id)}
              className={cn("group relative isolate flex h-full w-full flex-col items-start justify-start overflow-hidden rounded-[28px] p-5 text-left lg:min-h-[580px] lg:p-7", field === 0 ? "min-h-80" : "min-h-72", FIELDS[field])}>
              {field === 1 ? <Image src={darkWhite} alt="" unoptimized className="absolute inset-0 -z-10 h-full w-full object-cover object-[60%_38%] transition-transform duration-700 motion-safe:group-hover:scale-105" /> : null}
              <span className="relative z-10 block max-w-[75%]">
                <span className={cn(numberSize(tile.count, field), "rf-display block font-extrabold leading-[0.85] tracking-tight tabular-nums")}>{tile.count === null ? <><span aria-hidden="true">?</span><span className="sr-only">Count not known</span></> : <CountUp value={tile.count} />}</span>
                <span className="mt-3 block wrap-anywhere text-xl font-semibold leading-tight">{tile.label}</span>
              </span>
              {field === 1 ? null : tile.photos.slice(0, field === 0 ? 2 : 1).map((photo, at) => (
                <span key={at} className={cn("absolute block transition-transform duration-500 motion-safe:group-hover:-translate-y-4",
                  field === 0 ? (at === 0 ? "right-6 top-4 lg:right-7 lg:top-[90px]" : "right-[34%] top-14 delay-75 lg:right-[38%] lg:top-[190px]") : "right-4 top-[116px] lg:right-7 lg:top-[180px]")}>
                  <Bottle photo={photo} className={cn("w-auto max-w-none", field === 0 ? "h-[400px] lg:h-[680px]" : "h-[330px] lg:h-[640px]")} />
                </span>
              ))}
            </button>
          </motion.li>
        );
      })}
    </ul>
  );
}
