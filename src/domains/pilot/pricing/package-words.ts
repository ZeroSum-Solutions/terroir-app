// Apart from words.ts, whose dates need Intl: the list contract reads this, and live suites may not load Intl.
const PACKAGE_WORDS: Record<string, string> = { bottle: "Bottle", can: "Can", bag_in_box: "Bag in box", keg: "Keg" };
/** "Bottle", "Can", "Keg"; a kind this page does not know is just a package. */
export const packageWords = (packageKind: string): string => PACKAGE_WORDS[packageKind] ?? "Package";
