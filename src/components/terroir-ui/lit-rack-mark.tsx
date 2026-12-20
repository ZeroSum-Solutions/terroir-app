/** Original Lit Rack identity from the owner's selected v3 kit; decorative beside a named link. */
export function LitRackMark({ className, empty = false }: { className?: string; empty?: boolean }) {
  return <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <g fill="none" stroke="currentColor" strokeWidth="4">
      {[[11, 11], [32, 11], [11, 32], [32, 32], [53, 32], [11, 53], [32, 53], [53, 53]].map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="8" />)}
      {empty ? <circle cx="53" cy="11" r="8" /> : null}
    </g>
    {!empty ? <circle cx="53" cy="11" r="10" fill="var(--t-lit)" /> : null}
  </svg>;
}
