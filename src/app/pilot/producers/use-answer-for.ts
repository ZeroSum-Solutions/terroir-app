import type { Refused } from "./producers-api";

/** The refusals that put in doubt who is here. */
export const inDoubt = (code: Refused["code"] | undefined) => code === "ACCOUNT_CHANGED" || code === "SETUP_AUTH_REQUIRED";
