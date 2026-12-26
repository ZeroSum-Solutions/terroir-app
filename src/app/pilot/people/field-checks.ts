import {
  AGE_RULE, DISPLAY_NAME_MAX, displayNameSchema, HANDLE_MAX, HANDLE_MIN, handleSchema, isReservedHandle, NAME_FORBIDDEN, PEOPLE_REFUSALS,
} from "@/domains/pilot/people/port";
import type { Problems } from "./form-parts";

/** What is wrong with a field, in plain words, before anything is sent. The rules are the port's, and the server checks again. */

export function nameProblem(typed: string): string | null {
  if (typed.trim() === "") return "Type the name that other people see.";
  if (displayNameSchema.safeParse(typed).success) return null;
  if (NAME_FORBIDDEN.test(typed.trim())) return "There is a hidden character in that name. Type it again instead of pasting it.";
  return `That name can't be used. Use up to ${DISPLAY_NAME_MAX} characters with a letter or a number in it, without an @, and not a name of Terroir's own.`;
}

/** The form shows the @, so a person may type it too. */
export const typedHandle = (typed: string) => handleSchema.safeParse(typed.trim().replace(/^@/, ""));
export function handleProblem(typed: string): string | null {
  const handle = typedHandle(typed);
  if (!handle.success) return `Use ${HANDLE_MIN} to ${HANDLE_MAX} letters, numbers and single underscores. Start with a letter, and don't end with an underscore.`;
  return isReservedHandle(handle.data) ? PEOPLE_REFUSALS.PEOPLE_HANDLE_RESERVED.message : null;
}

/** Of `AgeFields`. A box that is not ticked stores nothing and says nothing about the person. */
export function ageProblems(form: FormData): Problems {
  return {
    country: form.get("country") ? null : "Choose the country you live in.",
    oldEnough: form.get("oldEnough") === null ? `This is only for people who are ${AGE_RULE.minimumAge} or older. Tick it if you are.` : null,
  };
}
export function termsProblems(form: FormData): Problems {
  return { agreed: form.get("agreed") === null ? "Tick this if you agree to the member terms." : null };
}
