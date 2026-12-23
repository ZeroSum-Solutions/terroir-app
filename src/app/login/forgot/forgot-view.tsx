import type { Metadata } from "next";
import { AuthCard, linkClassName } from "../auth-ui";
import { RECOVERY_REFUSALS } from "@/app/api/pilot/session/recovery/recovery-messages";
import { ForgotForm } from "./forgot-form";

export const forgotMetadata: Metadata = { title: "Set a new password" };

/** /login/forgot. Its links are plain: every page around sign-in is a document, never a router fetch. */
export function ForgotView({ offered }: { offered: boolean }) {
  return (
    <AuthCard>
      {offered ? <ForgotForm /> : (
        <>
          <h1 className="font-serif text-heading-sm tracking-tight text-ink">Set a new password</h1>
          <p className="mt-xs text-body-sm text-ink-soft">{RECOVERY_REFUSALS.NOT_OFFERED.message}</p>
        </>
      )}
      <div className="mt-lg border-t border-rule pt-md">
        <a href="/login" className={linkClassName}>Back to sign in</a>
      </div>
    </AuthCard>
  );
}
