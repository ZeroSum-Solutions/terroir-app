/** Any letter case confirms: a phone keyboard decides the case, not the person's intent. */
export function confirmWord(typed: string) {
  return typed.toUpperCase();
}

/** A phone keyboard starts in capitals and leaves a confirmation word alone. */
export const CONFIRM_WORD_INPUT = {
  type: "text",
  autoCapitalize: "characters",
  autoCorrect: "off",
  autoComplete: "off",
  spellCheck: false,
} as const;
