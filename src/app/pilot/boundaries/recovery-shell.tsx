import type { ReactNode } from "react";

export const DRAFT_SAFETY_NOTE =
  "Any delivery, pour or count you had started is still saved in this browser. Nothing was sent without you.";

export const BOUNDARY_LINK_PRIMARY =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill [background:var(--t-merlot-gradient)] [box-shadow:var(--t-shadow-merlot)] px-lg py-xs text-control font-semibold text-white transition-colors hover:[background:var(--t-merlot-gradient-hover)] focus-ring";

export const BOUNDARY_LINK_SECONDARY =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill border border-edge bg-surface px-md py-xs text-control font-medium text-ink transition-colors hover:bg-surface-raised focus-ring";

type BoundaryShellProps = {
  eyebrow?: string;
  heading: string;
  children: ReactNode;
};

export function BoundaryShell({
  eyebrow = "Terroir",
  heading,
  children,
}: BoundaryShellProps) {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg sm:py-2xl">
      <div className="mx-auto w-full max-w-(--container-prose)">
        <header className="mb-xl border-b border-rule pb-md">
          <p className="text-caption font-medium uppercase tracking-widest text-grey">
            {eyebrow}
          </p>
          <h1 className="mt-xs font-serif text-heading-sm text-ink">
            {heading}
          </h1>
        </header>
        {children}
      </div>
    </main>
  );
}
