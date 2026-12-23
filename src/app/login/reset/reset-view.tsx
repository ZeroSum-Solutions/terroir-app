import type { Metadata } from "next";
import { AuthCard } from "../auth-ui";
import { ResetSteps } from "./reset-steps";

/** The address opens with a one-time token, so no page or file this page asks for may learn it. */
export const resetMetadata: Metadata = { title: "Set a new password", referrer: "no-referrer" };

/** /login/reset. The browser alone reads the token; nothing is sent to Auth until Save password is pressed. */
export function ResetView() {
  return <AuthCard><ResetSteps /></AuthCard>;
}
