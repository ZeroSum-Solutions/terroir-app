import type { Metadata } from "next";
import { AuthCard } from "../auth-ui";
import { ResetSteps } from "./reset-steps";

/** The address carries a one-time token, so no page or file this page opens may learn it. */
export const resetMetadata: Metadata = { title: "Set a new password", referrer: "no-referrer" };

const TOKEN_HASH = /^[A-Za-z0-9_-]{16,256}$/;

/** /login/reset. Rendering reads the address only; nothing is sent to Auth until Continue is pressed. */
export async function ResetView({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token_hash: token } = await searchParams;
  return (
    <AuthCard>
      <ResetSteps tokenHash={typeof token === "string" && TOKEN_HASH.test(token) ? token : null} />
    </AuthCard>
  );
}
