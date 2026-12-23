import { asksAboutHealthOrDiet } from "./health-question";
import { namesAFood } from "./ingredient-question";

/**
 * Goes with every wine the search gives, whatever was asked. The word rules
 * refuse the questions they know, but there is always another way to ask what
 * is in a wine, so the answer itself says what it can't tell.
 */
export const CONTENTS_NOTICE = "This can’t tell you what a wine contains or whether it’s safe for an allergy or a diet. Check the label or ask the producer.";

const PLACE = "(?:stock|storage|house|cellar|bar|fridge|cooler|kitchen|menu|list|room|bins?|racks?|shelf|shelves)";
/** "What's in the Syrah", "made with it", "contain". "What's in stock" and "what's in the cellar" are not. */
const CONTENTS = new RegExp(`\\b(?:contain\\w*|ingredients?|made\\s+(?:with|from|of)|what(?:['’]?s|\\s+is|\\s+are)\\s+in\\b(?!\\s+(?:(?:the|our|my|this)\\s+)?(?:(?!in\\b)\\p{L}+\\s+)?${PLACE}\\b))`, "iu");

/** Whether an answer that is only about stock needs the sentence too. An earlier question about contents or health still counts; an earlier dish doesn't. */
export function needsContentsNotice(said: string, earlier: readonly string[] = []): boolean {
  return namesAFood(said) || [said, ...earlier].some((text) => CONTENTS.test(text) || asksAboutHealthOrDiet(text));
}
