import { z } from "zod";
import { AGE_RULE } from "@/domains/pilot/people/age-rule";

/** One rule for visitors and members. A new version ends every visitor's answer. */
export { AGE_RULE };

/** How long a browser keeps a visitor's answer. The age page prints it. */
export const AGE_COOKIE_DAYS = 30;

/**
 * The code of the 403 that a public read gives a visitor who has not answered; `/pilot/age` ends it. A joined member whose
 * answer is missing or out of date gets PEOPLE_AGE_NEEDED instead, on reads too: only their account can end that one, with
 * the People lane's `confirm_age`, and never this cookie.
 */
export const AGE_NEEDED = "age_needed";

/** The body of POST /api/pilot/age. Only a yes is ever sent: a no stays in the browser. */
export const visitorAgeSchema = z.strictObject({ oldEnough: z.literal(true), ruleVersion: z.string().min(1).max(40) });

/**
 * GET /api/pilot/age: whose yes is there, the signed-in member's, this browser's or nobody's, and how this browser is
 * signed in. For a joined member only "account" counts.
 */
export const ageStandingSchema = z.strictObject({
  version: z.literal(1), confirmedBy: z.enum(["account", "browser"]).nullable(), account: z.enum(["none", "signed_in", "joined"]),
});
export type AgeStanding = z.infer<typeof ageStandingSchema>;
