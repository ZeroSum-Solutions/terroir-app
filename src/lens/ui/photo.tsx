import Image from "next/image";
import { wineStyleOf, type WineStyle } from "@/lens/core/wine-style";

/** Local photographs only (public/photos). Each carries its real size and a plain description. */
const SCENES = {
  pour: { src: "/photos/pour.jpg", width: 960, height: 537, alt: "A glass of red wine, tilted mid-swirl on a white table" },
  bottles: { src: "/photos/bottles-row.jpg", width: 900, height: 504, alt: "Five unlabeled wine bottles in a row: red, white, rosé, sparkling and red" },
  hands: { src: "/photos/hands.jpg", width: 900, height: 375, alt: "Black and white photograph of a hand pouring red wine into a glass" },
} as const;
export type Scene = keyof typeof SCENES;

const GLASS: Record<WineStyle | "none", string> = {
  red: "A glass of red wine", white: "A glass of white wine", rose: "A glass of rosé", sparkling: "A glass of sparkling wine", none: "An empty wine glass",
};
const BOTTLE: Record<WineStyle, string> = {
  red: "red wine", white: "white wine", rose: "rosé", sparkling: "sparkling wine",
};

/** A wide photograph that sits on the white field (multiply keeps its white background the field's own). */
export function ScenePhoto({ scene, className = "" }: { scene: Scene; className?: string }) {
  const { src, width, height, alt } = SCENES[scene];
  return <Image unoptimized loading="eager" src={src} width={width} height={height} alt={alt} className={`mix-blend-multiply ${className}`} />;
}

/** A portrait of the wine's colour in a glass. The photo stands for the style, not the actual bottle. */
export function WinePhoto({ wineId, className = "" }: { wineId: string | null | undefined; className?: string }) {
  const style = wineStyleOf(wineId) ?? "none";
  const src = style === "none" ? "/photos/glass-empty.jpg" : `/photos/chip-${style}.jpg`;
  const [width, height] = style === "none" ? [480, 637] : [480, 480];
  return <Image unoptimized src={src} width={width} height={height} alt={GLASS[style]} className={`object-cover ${className}`} />;
}

/**
 * A generic, unlabeled bottle of the wine's style, standing on the card. It is not a picture of the real bottle,
 * and its alt text says so. A wine with no known style shows no bottle. Every bottle has the same height in its frame.
 */
export function BottlePhoto({ wineId, className = "" }: { wineId: string | null | undefined; className?: string }) {
  const style = wineStyleOf(wineId);
  if (!style) return null;
  return (
    <Image unoptimized src={`/photos/bottle-${style}.jpg`} width={260} height={640}
      alt={`A generic unlabeled bottle of ${BOTTLE[style]}, not the actual bottle`}
      className={`bottle-photo ${className}`} />
  );
}

/** The docked lens: a real glass disc photographed from above, with a rim and a highlight on top. Decorative. */
export function LensBead({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`lens-bead ${className}`}>
      <Image unoptimized src="/photos/lens-bead.jpg" width={160} height={160} alt="" />
    </span>
  );
}

/** A bottle standing at the right edge of a card's head, with a soft contact shadow. Nothing is written over it. */
export function BottleStand({ wineId, className = "h-36" }: { wineId: string | null | undefined; className?: string }) {
  if (!wineStyleOf(wineId)) return null;
  return <span className="bottle-stand -mt-xs"><BottlePhoto wineId={wineId} className={className} /></span>;
}
