import { PRODUCER_NAME_MAX, producerNameKey, producerNameSchema } from "@/domains/pilot/producers/port";

/** A typed or pasted name, with a plain space for every kind of space in it. */
export const tidyName = (typed: string) => typed.replace(/[\p{Zs}\t]/gu, " ").trim();

/** Why a name can't be a producer's, in plain words, before anything is sent. The rules are the port's, and the server checks again. */
export function nameProblem(typed: string): string | null {
  const name = tidyName(typed);
  if (producerNameSchema.safeParse(name).success) return null;
  if (name.length > PRODUCER_NAME_MAX || producerNameKey(name) === "") return `Type the producer’s name, up to ${PRODUCER_NAME_MAX} characters, with a letter or a number in it.`;
  return "That name can’t be used. Leave out quotation marks and other special signs. These work: ’ . , & ( ) [ ] / + : · ° –. It also can’t be a name of Terroir’s own.";
}
