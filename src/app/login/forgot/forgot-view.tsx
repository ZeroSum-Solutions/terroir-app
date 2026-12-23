import type { Metadata } from "next";
import { AuthCard, linkClassName } from "../auth-ui";
import { ForgotForm } from "./forgot-form";

export const forgotMetadata: Metadata = { title: "Set a new password" };

/** /login/forgot. Its links are plain: every page around sign-in is a document, never a router fetch. */
export function ForgotView() {
  return (
    <AuthCard>
      <ForgotForm />
      <div className="mt-lg border-t border-rule pt-md">
        <a href="/login" className={linkClassName}>Back to sign in</a>
      </div>
    </AuthCard>
  );
}
