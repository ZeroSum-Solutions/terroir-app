import { passwordResetOn } from "@/lib/auth/password-reset-switch";
import { ForgotView, forgotMetadata } from "./forgot-view";

export const metadata = forgotMetadata;
/** The switch is read when the page is asked for, not when the app is built. */
export const dynamic = "force-dynamic";

export default function ForgotPage() {
  return <ForgotView offered={passwordResetOn()} />;
}
