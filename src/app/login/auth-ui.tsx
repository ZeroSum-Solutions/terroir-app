import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import "../pilot/red-field/red-field.css";

export const inputClassName =
  "min-h-11 w-full rounded-pill border border-edge bg-surface px-md text-control text-ink outline-none transition-colors placeholder:text-grey hover:border-ink-soft focus-ring";
export const labelClassName = "text-body-sm font-medium text-ink";
export const linkClassName =
  "inline-flex min-h-11 items-center rounded-pill px-sm -ml-sm text-body-sm font-medium text-ink underline decoration-rule-strong underline-offset-4 hover:decoration-ink focus-ring";
export const primaryClassName =
  "flex min-h-11 items-center justify-center gap-xs rounded-pill bg-primary px-md text-control font-semibold text-seal-ink outline-none transition-colors hover:bg-primary-hover focus-ring disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:bg-primary";

export function FormError({ id, children }: { id: string; children: ReactNode }) {
  return <div id={id} role="alert" aria-live="assertive"
    className="rounded-md border border-risk-ink/30 bg-risk-wash px-md py-sm text-body-sm text-risk-ink">{children}</div>;
}

export function SubmitButton({ pending, disabled = false, pendingLabel, children }: { pending: boolean; disabled?: boolean; pendingLabel: string; children: ReactNode }) {
  return (
    <button type="submit" disabled={pending || disabled} aria-disabled={pending || disabled} className={`mt-xs ${primaryClassName}`}>
      {pending ? <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden />{pendingLabel}</> : children}
    </button>
  );
}

export const authHeadingClassName = "rf-display max-w-[8em] text-[clamp(2.75rem,13vw,4rem)] font-extrabold leading-[0.95] tracking-[-0.03em] text-ink outline-none";

/** The sign-in page's frame on its own, for the short steps around it. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <main data-look="red-field" data-chrome="page" className="min-h-dvh">
      <div className="mx-auto min-h-dvh max-w-[90rem] bg-(--rf-field) px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] lg:px-10 lg:pb-10 lg:pt-6">
        <p className="rf-display flex min-h-11 items-center text-2xl font-extrabold tracking-tight">Terroir</p>
        <div className="mt-4 max-w-[28rem] lg:mt-16">{children}</div>
      </div>
    </main>
  );
}
