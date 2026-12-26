import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { safeNext } from "@/lib/api/safe-redirect";
import { passwordResetOn } from "@/lib/auth/password-reset-switch";
import { authErrorMessage } from "@/lib/auth/redirects";
import { Bottle, SHELF, SHELF_HEIGHT } from "../pilot/red-field/bottle";
import { JoinLink } from "./join-link";
import { PasswordForm } from "./password-form";
import "../pilot/red-field/red-field.css";

export const metadata: Metadata = {
  title: "Sign in",
  other: { "design-source": "Stash House: Vintry in motion, m_e8b2445765fc4bb28c4e54a07cd932ea, revision 2" },
};

type SearchParams = Promise<{ error?: string; next?: string; [key: string]: string | undefined }>;

/** The front door: one shelf, one heading and one thing to do. */
export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const { error: errorCode, next } = await searchParams;
  const safePostLoginPath = safeNext(next, "/pilot");
  const error = authErrorMessage(errorCode);

  return (
    <main data-look="red-field" data-chrome="page" className="min-h-dvh">
      <div className="relative isolate mx-auto flex min-h-dvh max-w-[90rem] flex-col bg-(--rf-field) px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] lg:px-10 lg:pb-10 lg:pt-6">
        <div className="flex min-h-11 items-center justify-between gap-4">
          <p className="rf-display text-2xl font-extrabold tracking-tight">Terroir</p>
          <Link href="/pilot/tour" className="inline-flex min-h-11 items-center text-[15px] font-semibold text-(--rf-soft) underline decoration-1 underline-offset-4 transition hover:text-(--rf-ink)">Take the sample tour</Link>
        </div>
        <h1 className="rf-display mt-4 max-w-[5em] text-[clamp(2.75rem,13vw,4rem)] font-extrabold leading-[0.95] tracking-[-0.03em] lg:mt-16 lg:text-8xl">Sign in to Terroir</h1>
        <div className="mt-auto grid items-end gap-6 pt-6 lg:grid-cols-[26rem_1fr] lg:gap-20">
          <div aria-hidden="true" className="flex items-end justify-between [@media(max-height:600px)]:hidden lg:order-2 lg:justify-end lg:gap-[2vw]">
            {SHELF.map((photo) => <Bottle key={photo.src} eager photo={photo} className={SHELF_HEIGHT} />)}
          </div>
          <div>
            <PasswordForm nextPath={safePostLoginPath} initialError={error} passwordReset={passwordResetOn()} />
            {/* The form is there at once. The link comes when the server knows, into a space that is kept for it. */}
            <div className="mt-md min-h-11"><Suspense fallback={null}><JoinLink /></Suspense></div>
          </div>
        </div>
      </div>
    </main>
  );
}
