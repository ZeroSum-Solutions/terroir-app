/**
 * One rule for every country until the owner sets a table. The visitor's age screen uses the same rule. It stands alone,
 * with no import, so that a page which only prints the number does not load the whole port.
 */
export const AGE_RULE = { version: "age-1", minimumAge: 21 } as const;
