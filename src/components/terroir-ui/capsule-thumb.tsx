/** Abstract inventory capsule, never a producer photograph or inferred wine style. */
export function CapsuleThumb({ label, className = "" }: { label?: string; className?: string }) {
  return <span className={`lit-rack-capsule ${className}`} aria-hidden="true" title={label || "Wine"}><span>Wine</span></span>;
}
