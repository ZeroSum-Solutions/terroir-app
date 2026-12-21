import Link from "next/link";
import {
  BOUNDARY_LINK_PRIMARY,
  BOUNDARY_LINK_SECONDARY,
  BoundaryShell,
} from "./boundaries/recovery-shell";

export default function PilotNotFound() {
  return (
    <BoundaryShell eyebrow="Terroir · 404" heading="This workspace page was not found">
      <section className="space-y-md rounded-card border border-edge bg-surface p-lg">
        <p className="text-control text-ink-soft">
          The page you opened does not exist in this pilot workspace or may have
          moved. Check the address, or continue from your workspace home or
          Today queue.
        </p>
        <div className="flex flex-wrap items-center gap-sm pt-xs">
          <Link href="/pilot" className={BOUNDARY_LINK_PRIMARY}>
            Back to workspace
          </Link>
          <Link href="/pilot/today" className={BOUNDARY_LINK_SECONDARY}>
            Open Today
          </Link>
        </div>
      </section>
    </BoundaryShell>
  );
}
