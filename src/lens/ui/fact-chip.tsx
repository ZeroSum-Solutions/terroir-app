/** A fact inside a sentence that jumps to the card that holds it. */
export function FactChip({ label, targetCardId }: { label: string; targetCardId: string }) {
  return (
    <a href={`#${targetCardId}`} className="btn-glass mx-2xs inline-flex min-h-11 whitespace-normal items-center rounded-pill border px-sm align-middle text-body-sm font-semibold text-ink no-underline focus-ring">
      {label}
    </a>
  );
}
