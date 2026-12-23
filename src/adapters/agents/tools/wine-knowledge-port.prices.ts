/**
 * Prices said in a wine question. Terroir's wine facts hold none, so a price
 * is taken out before the search: "under $20" must never find the 2020 vintage.
 */
const AMOUNT = "\\d+(?:[.,]\\d+)*";
const CURRENCY = "(?:dollars?|bucks|euros?|pounds?|quid|usd|eur|gbp)";
const LIMIT = "(?:under|over|below|above|(?:less|more|cheaper)\\s+than|up\\s+to|at\\s+(?:most|least)|max(?:imum)?|min(?:imum)?|around|about|between)";
/** "Over 2015" is a vintage, "under 750 ml" a size and "over 5 years" an age. */
const NOT_A_PRICE = "(?![\\d.,]*\\d)(?!\\s*(?:%|percent|ml|cl|l|lt|litres?|liters?|years?|yrs?|guests?|people|bottles?|cases?|glasses|degrees)(?![\\p{L}]))";
const EACH = "(?:\\s+(?:a|per|each)(?:\\s+(?:bottle|glass|head))?)?";
const PRICE = `(?:[$€£]\\s*${AMOUNT}(?:\\s*${CURRENCY}\\b)?|${AMOUNT}\\s*(?:[€£$]|${CURRENCY}\\b))`;
const PRICES = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:for|at)\\s+)?(?:(?:${LIMIT}\\s+)?${PRICE}(?:\\s*(?:-|–|to|and)\\s*(?:${PRICE}|${AMOUNT}\\b))?|${LIMIT}\\s+(?!(?:18|19|20)\\d\\d\\b)${AMOUNT}${NOT_A_PRICE})${EACH}`, "giu");

/** The question without its prices, and each price in the words it was said in. */
export function withoutPrices(query: string): { asked: string; prices: string[] } {
  const prices = [...query.matchAll(PRICES)].map(([said]) => said.replace(/^\s*(?:for|at)\s+(?!least|most)/i, "").trim());
  return { asked: prices.length > 0 ? query.replace(PRICES, " ").replace(/\s+/g, " ").trim() : query, prices };
}
