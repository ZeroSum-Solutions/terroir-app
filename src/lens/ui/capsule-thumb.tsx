import { wineStyleOf } from "@/lens/core/wine-style";

/** A wine-style chip: a photograph of the wine's colour in a glass, or an empty glass when the style is unknown. Decorative. */
export function CapsuleThumb({ label, wineId, className = "" }: { label?: string; wineId?: string | null; className?: string }) {
  return <span className={`wine-chip ${className}`} data-style={wineStyleOf(wineId) ?? "none"} aria-hidden="true" title={label || "Wine"} />;
}
