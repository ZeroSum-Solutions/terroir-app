import type { AdviceCandidate } from "@/domains/pilot/advice/contract";

type Facts = AdviceCandidate["evidence"][number]["facts"];
export type FactValues = {
  style: NonNullable<Facts["style"]>;
  sweetness: NonNullable<Facts["sweetness"]>;
  body: NonNullable<Facts["body"]>;
};
export type FactField = keyof FactValues;
export const FACT_FIELDS: readonly FactField[] = ["style", "body", "sweetness"];

/** What usually suits a dish. A field left out means the guide has no preference. */
export type PairingRule = { readonly [F in FactField]?: readonly FactValues[F][] };

/**
 * General rules of thumb written for Terroir: from a kind of dish to the style, body and sweetness
 * that usually suit it. They say nothing about any one bottle. A wine is only suggested when its own
 * recorded facts meet a rule. Change a rule, raise the version.
 */
export const PAIRING_GUIDE = {
  label: "Terroir pairing guide",
  version: 1,
  rules: {
    "Beef": { style: ["red"], body: ["full"], sweetness: ["dry"] },
    "Lamb": { style: ["red"], body: ["medium", "full"], sweetness: ["dry"] },
    "Game Meat": { style: ["red"], body: ["medium", "full"], sweetness: ["dry"] },
    "Veal": { style: ["red", "white"], body: ["medium"], sweetness: ["dry"] },
    "Pork": { style: ["red", "white", "rose"], body: ["medium"], sweetness: ["dry", "off_dry"] },
    "Poultry": { style: ["white", "red", "rose"], body: ["light", "medium"], sweetness: ["dry"] },
    "Cured Meat": { style: ["red", "rose", "sparkling"], body: ["light", "medium"], sweetness: ["dry"] },
    "Barbecue": { style: ["red", "rose"], body: ["medium", "full"], sweetness: ["dry"] },
    "Shellfish": { style: ["white", "sparkling"], body: ["light"], sweetness: ["dry"] },
    "Lean Fish": { style: ["white", "sparkling"], body: ["light"], sweetness: ["dry"] },
    "Rich Fish": { style: ["white", "rose"], body: ["medium", "full"], sweetness: ["dry"] },
    "Pasta": { style: ["red", "white"], body: ["medium"], sweetness: ["dry"] },
    "Vegetarian": { style: ["white", "rose"], body: ["light", "medium"], sweetness: ["dry"] },
    "Mushrooms": { style: ["red"], body: ["light", "medium"], sweetness: ["dry"] },
    "Spicy Food": { style: ["white", "rose", "sparkling"], body: ["light"], sweetness: ["off_dry"] },
    "Goat Cheese": { style: ["white"], body: ["light"], sweetness: ["dry"] },
    "Soft Cheese": { style: ["sparkling", "white"], body: ["light", "medium"], sweetness: ["dry"] },
    "Hard Cheese": { style: ["red"], body: ["medium", "full"], sweetness: ["dry"] },
    "Maturated Cheese": { style: ["red", "fortified"], body: ["full"] },
    "Blue Cheese": { style: ["fortified", "white"], sweetness: ["sweet"] },
    "Sweet Dessert": { style: ["fortified", "white"], sweetness: ["sweet"] },
    "Fruit Dessert": { style: ["white", "sparkling"], sweetness: ["sweet", "off_dry"] },
    "Appetizer": { style: ["sparkling", "white", "rose"], body: ["light"], sweetness: ["dry"] },
    "Snack": { style: ["sparkling", "white", "rose"], body: ["light"], sweetness: ["dry"] },
  } satisfies Record<string, PairingRule>,
} as const;

/** What suits one kind of dish. "Fish" covers two kinds, and each has its own rule. */
export function guidePreferences(group: string, field: FactField): readonly string[] {
  const rules: Readonly<Record<string, PairingRule>> = PAIRING_GUIDE.rules;
  return rules[group]?.[field] ?? [];
}

/** The kind of dish in a sentence. */
export const dishKind = (group: string) => group === "Maturated Cheese" ? "aged cheese" : group === "Game Meat" ? "game" : group.toLowerCase();
