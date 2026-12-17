/** Marks a page whose figures are sample data. */
export function SampleBadge({ className = "" }: { className?: string }) {
  return <span className={`tag-well shrink-0 ${className}`}>Sample</span>;
}
