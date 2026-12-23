import { isYear } from "../follow-up/amounts";
import { sizeInWords } from "../receiving/parse-receiving";

/** The sizes wine comes in, in ml. Any other number of ml said beside a wine is how much is short of it. */
const SOLD_SIZES = new Set([187, 200, 250, 330, 375, 500, 620, 700, 720, 750, 1000, 1500, 2250, 3000, 4500, 5000, 6000, 9000, 12000, 15000, 18000]);
const FILLER = "(?:\\s+(?:about|around|nearly|almost|only|just|over|exactly|roughly|some|another|a))*";
const ML = /\b(\d+(?:\.\d+)?)[\s-]*(ml|millilit(?:er|re)s?|cl|l|lit(?:er|re)s?)\b/gi;
const WE_ARE = new RegExp(`\\b(?:we(?:\\s+(?:are|were|came|come))?|by|there\\s+(?:is|are|was|were))${FILLER}\\s*$`, "i");
const SHORT_BEFORE = new RegExp(`\\b(?:short|missing|down|over|under|off|lost|less|more)${FILLER}\\s*$`, "i");
const GAP_AFTER = /^\s*(?:shortage|shortfall|variance|difference|discrepancy|gap)\b/i;
const ENDS_AMOUNT = /^\s*(?:$|[?.!,;]|(?:on|of|in|from|for|with|at|and|again|after|since|this|last|tonight|today|yesterday)\b)/i;
const SHORT_AFTER = /^\s*(?:short|missing|over|under|less|more|gone|off|down|difference|shortage|variance|too)\b/i;

const NUMBER = "(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|couple|few|several|dozen|some)";
/** "3 bottles", "two cases", "a couple of bottles", "half a case". */
const PACKAGES = new RegExp(`\\b(?:an?\\s+)?(${NUMBER})(?:\\s+(?:an?|and|half|more|full|whole|of|dozen))*\\s+(?:bottles?|btls?|cases?)\\b`, "gi");

/** Takes out how much is short, which says nothing of which wine: "3 bottles", "we are 750 ml short". A size beside a wine's name stays: "the Chablis 750ml". */
export function withoutShortAmounts(text: string): string {
  return text.replace(PACKAGES, (whole, number: string) => (isYear(number) ? whole : " "))
    .replace(ML, (whole, value: string, unit: string, at: number, all: string) => {
      const before = all.slice(0, at), after = all.slice(at + whole.length);
      const ml = Number(/\d+/.exec(sizeInWords(`${value} ${unit}`))?.[0]);
      const odd = !SOLD_SIZES.has(ml);
      const amount = WE_ARE.test(before) || /^\s*of\b/i.test(after) || (GAP_AFTER.test(after) && /\b(?:the|an?|our|this|that)\s*$/i.test(before))
        || (SHORT_BEFORE.test(before) && (odd || ENDS_AMOUNT.test(after))) || (odd && SHORT_AFTER.test(after));
      return amount ? " " : whole;
    });
}
