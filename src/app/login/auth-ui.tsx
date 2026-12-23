import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { LitRackMark } from "@/components/terroir-ui/lit-rack-mark";

export const inputClassName =
  "min-h-11 w-full rounded-pill border border-edge bg-surface px-md text-control text-ink outline-none transition-colors placeholder:text-grey hover:border-ink-soft focus-ring";
export const labelClassName = "text-body-sm font-medium text-ink";
export const linkClassName =
  "inline-flex min-h-11 items-center rounded-pill px-sm -ml-sm text-body-sm font-medium text-ink underline decoration-rule-strong underline-offset-4 hover:decoration-ink focus-ring";
export const primaryClassName =
  "flex min-h-11 items-center justify-center gap-xs rounded-pill bg-primary px-md text-control font-medium text-seal-ink outline-none transition-colors hover:bg-primary-hover focus-ring disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:bg-primary";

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

/** The sign-in card on its own, for the short steps around it. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-dvh bg-canvas text-ink">
      <div className="mx-auto grid min-h-dvh w-full max-w-[440px] content-start gap-xl px-md py-lg sm:py-xl lg:content-center">
        <p className="flex items-center gap-xs font-serif text-heading-sm tracking-tight text-ink">
          <LitRackMark className="size-8 shrink-0" />
          <span>terroir</span>
        </p>
        <div className="rounded-card border border-rule bg-surface p-lg shadow-card sm:p-xl">{children}</div>
      </div>
    </main>
  );
}
