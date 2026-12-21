import type { ReactNode } from "react";

export const DRAFT_SAFETY_NOTE =
  "Any receiving, service, or count drafts retained in this browser remain safe locally. Nothing was lost or silently submitted.";

export const BOUNDARY_LINK_PRIMARY =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill border border-transparent bg-primary px-md py-xs text-control font-medium text-seal-ink transition-colors hover:bg-primary-hover focus-ring";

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
