/** Every way a count is said. One pattern for all: a form known in one place only would be read as something else in another. */
export const COUNT_VERB = "(?:exact\\s+count|counted|count(?:\\s+as)?)(?:\\s+(?:just|only|exactly))*";
/** What an amount is said in: a container, cases or ml. */
export const UNIT_WORD = "(?:bottles?|btls?|cans?|kegs?|bag[\\s-]*in[\\s-]*box(?:es)?|boxes|cases?|packages?|ml|millilit(?:er|re)s?)\\b";
