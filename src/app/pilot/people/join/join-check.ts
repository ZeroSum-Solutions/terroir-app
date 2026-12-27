import { AGE_RULE, displayNameSchema, emailSchema, MEMBER_CONSENT, newPasswordSchema, type PeopleCommand } from "@/domains/pilot/people/port";
import { NEW_PASSWORD_MAX_BYTES, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";
import { ageProblems, handleProblem, nameProblem, termsProblems, typedHandle } from "../field-checks";
import type { Problems } from "../form-parts";

type Join = Extract<PeopleCommand, { kind: "join" }>;
export type JoinDetails = Pick<Join, "handle" | "displayName" | "age" | "consent">;
export type SignUp = { email: string; password: string };
export type Checked = { ok: true; details: JoinDetails; signUp: SignUp | null } | { ok: false; problems: Problems };

/** In the order of the form: the first one with a problem takes the focus. */
export const JOIN_FIELDS = ["email", "password", "passwordAgain", "handle", "displayName", "country", "oldEnough", "agreed"] as const;

/** The form as it is sent, or what is wrong with each field. Without an account it also asks for an email and a password. */
export function checkJoin(form: FormData, hasAccount: boolean): Checked {
  const typed = (name: string) => String(form.get(name) ?? "");
  const email = emailSchema.safeParse(typed("email")), password = typed("password");
  const handle = typedHandle(typed("handle")), displayName = displayNameSchema.safeParse(typed("displayName"));
  const problems: Problems = {
    ...(hasAccount ? {} : signUpProblems(email.success, password, typed("passwordAgain"))),
    handle: handleProblem(typed("handle")), displayName: nameProblem(typed("displayName")), ...ageProblems(form), ...termsProblems(form),
  };
  if (Object.values(problems).some(Boolean) || !handle.success || !displayName.success) return { ok: false, problems };
  return {
    ok: true,
    signUp: hasAccount || !email.success ? null : { email: email.data, password },
    details: {
      handle: handle.data, displayName: displayName.data,
      age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: typed("country") },
      consent: { agreed: true, version: MEMBER_CONSENT.version },
    },
  };
}

function signUpProblems(emailFits: boolean, password: string, again: string): Problems {
  const problems: Problems = {};
  if (!emailFits) problems.email = "Enter your email address, such as name@example.com.";
  if ([...password].length < NEW_PASSWORD_MIN) problems.password = `Use at least ${NEW_PASSWORD_MIN} characters.`;
  else if (!newPasswordSchema.safeParse(password).success) problems.password = `That password is too long. Use up to ${NEW_PASSWORD_MAX_BYTES} plain letters, numbers and symbols. Accented letters and emoji count for more.`;
  else if (password !== again) problems.passwordAgain = "The two passwords don't match. Type this one again.";
  return problems;
}
