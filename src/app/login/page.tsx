import type { Metadata } from "next";
import { safeNext } from "@/lib/api/safe-redirect";
import { authErrorMessage } from "@/lib/auth/redirects";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Sign in" };

type SearchParams = Promise<{ error?: string; next?: string; [key: string]: string | undefined }>;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const { error: errorCode, next } = await searchParams;
  const safePostLoginPath = safeNext(next, "/pilot");
  const error = authErrorMessage(errorCode);

  return (
    <main className="dawn-gradient flex min-h-screen items-center justify-center px-md py-lg sm:px-lg sm:py-xl">
      <div className="glass w-full max-w-[420px] rounded-card p-lg sm:p-xl">
        <div className="mb-lg text-center">
          <div className="mb-sm font-sans text-[13px] font-medium uppercase tracking-[0.22em] text-ink">
            TERR<span className="text-mark">OIR</span>
          </div>
          <h1 className="font-serif text-heading-sm leading-tight text-ink">Sign in with password</h1>
          <p className="mt-xs text-[14px] font-light text-grey">Use your work email and password.</p>
        </div>
        <PasswordForm nextPath={safePostLoginPath} initialError={error} />
      </div>
    </main>
  );
}
