import type { Metadata } from "next";
import Link from "next/link";
import { ListChecks, PackageOpen, Wine } from "lucide-react";
import { LitRackMark } from "@/components/terroir-ui/lit-rack-mark";
import { safeNext } from "@/lib/api/safe-redirect";
import { authErrorMessage } from "@/lib/auth/redirects";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";
import { linkClassName } from "./auth-ui";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Sign in" };

type SearchParams = Promise<{ error?: string; next?: string; [key: string]: string | undefined }>;

// What the product does today, in the words a floor team uses. No claims beyond the shipped flows.
const JOBS = [
  { Icon: PackageOpen, title: "Receive deliveries", body: "Check what arrived, then record it." },
  { Icon: Wine, title: "Pour during service", body: "Find the bottle, then record each pour." },
  { Icon: ListChecks, title: "Count the cellar", body: "Count the bottles and review what differs." },
] as const;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const { error: errorCode, next, reset_done: resetDone } = await searchParams;
  const safePostLoginPath = safeNext(next, "/pilot");
  const error = authErrorMessage(errorCode);
  // No link to a page the route policy still refuses.
  const forgot = classifyPilotRoute("/login/forgot", "GET") === "candidate-page"
    ? <a href="/login/forgot" className={`${linkClassName} self-start`}>Forgot your password?</a> : null;

  return (
    <main className="min-h-dvh bg-canvas text-ink">
      <div className="mx-auto grid min-h-dvh w-full max-w-(--container-page) content-start gap-xl px-md py-lg sm:px-lg sm:py-xl lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:content-center lg:gap-x-3xl lg:gap-y-xl lg:px-xl">
        <p className="flex items-center gap-xs font-serif text-heading-sm tracking-tight text-ink lg:col-start-1 lg:row-start-1 lg:self-end">
          <LitRackMark className="size-8 shrink-0" />
          <span>terroir</span>
        </p>

        <section aria-labelledby="login-heading" className="w-full max-w-[440px] justify-self-center rounded-card border border-rule bg-surface p-lg shadow-card sm:p-xl lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-center">
          <h1 id="login-heading" className="font-serif text-heading-sm tracking-tight text-ink">Sign in to Terroir</h1>
          <p className="mt-xs text-body-sm text-ink-soft">Use the work email and password your venue gave you.</p>
          {resetDone === "1" && !error ? (
            <p role="status" className="mt-md rounded-md border border-rule bg-canvas px-md py-sm text-body-sm text-ink">Your password is changed. Sign in with the new one.</p>
          ) : null}
          <div className="mt-lg">
            <PasswordForm nextPath={safePostLoginPath} initialError={error} footer={forgot} />
          </div>
          <div className="mt-lg border-t border-rule pt-md">
            <p className="text-body-sm text-ink-soft">New to Terroir? Look around with sample wines first. Nothing in the tour is real or saved.</p>
            <Link href="/pilot/tour" className={`mt-xs ${linkClassName}`}>
              Take the sample tour
            </Link>
          </div>
        </section>

        <section aria-labelledby="login-about" className="grid gap-lg lg:col-start-1 lg:row-start-2 lg:self-start">
          <div className="grid gap-xs">
            <p className="text-caption uppercase text-grey">For restaurant wine programs</p>
            <h2 id="login-about" className="max-w-[18ch] font-serif text-heading-sm tracking-tight text-ink lg:text-heading">
              Wine inventory for the whole team.
            </h2>
          </div>
          <ul className="grid gap-md sm:grid-cols-3 lg:grid-cols-1">
            {JOBS.map(({ Icon, title, body }) => (
              <li key={title} className="flex gap-sm">
                <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-pill border border-rule bg-surface text-mark">
                  <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="grid gap-3xs">
                  <span className="text-control font-medium text-ink">{title}</span>
                  <span className="text-body-sm text-ink-soft">{body}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
