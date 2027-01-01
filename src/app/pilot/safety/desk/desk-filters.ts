import { ITEM_KINDS, REPORTABLE_KINDS, type SafetyRead } from "@/domains/pilot/safety/port";

import type { SafetyFilterChoice, SafetyListFilterConfig } from "../safety-filters";
import { capital } from "../safety-words";
import { caseTitle, reasonsWords, STATE, type DeskState } from "./desk-words";

export type DeskRow = SafetyRead<"desk">["rows"][number];

const BIDI_ISOLATES = /[\u2068\u2069]/g;

/** Builds folded-search text from what is shown on a moderation desk row. */
export function deskCaseSearchText(row: DeskRow): string {
  const parts = [
    caseTitle(row).replace(BIDI_ISOLATES, ""),
    reasonsWords(row.reasons),
    row.itemState === "visible" ? "" : STATE[row.itemState],
  ];
  return parts.filter(Boolean).join(" ");
}

/** Item-type filter choices matching every reportable content kind on the desk. */
export const DESK_KIND_CATEGORIES: readonly SafetyFilterChoice<DeskRow>[] = REPORTABLE_KINDS.map((kind) => ({
  id: kind,
  label: capital(ITEM_KINDS[kind]),
  match: (row) => row.item.kind === kind,
}));

/** Item-status filter choices reflecting whether reported content is visible, hidden, or deleted. */
export const DESK_STATE_CATEGORIES: readonly SafetyFilterChoice<DeskRow>[] = [
  { id: "visible", label: "Not hidden", match: (row) => row.itemState === "visible" },
  { id: "hidden", label: "Hidden", match: (row) => row.itemState === "hidden" },
  { id: "deleted", label: "Deleted", match: (row) => row.itemState === "deleted" },
];

export const DESK_FILTERS: Record<DeskState, SafetyListFilterConfig<DeskRow>> = {
  open: {
    searchLabel: "Find in open cases",
    placeholder: "Person, item, or reason",
    clearSearchLabel: "Clear open cases search",
    textOf: deskCaseSearchText,
    categoryLabel: "Item type",
    allCategoryLabel: "All types",
    categories: DESK_KIND_CATEGORIES,
    secondaryCategoryLabel: "Item status",
    allSecondaryCategoryLabel: "All statuses",
    secondaryCategories: DESK_STATE_CATEGORIES,
    moreWord: "later ones",
    singular: "case",
    plural: "cases",
  },
  decided: {
    searchLabel: "Find in decided cases",
    placeholder: "Person, item, reason, or status",
    clearSearchLabel: "Clear decided cases search",
    textOf: deskCaseSearchText,
    categoryLabel: "Item type",
    allCategoryLabel: "All types",
    categories: DESK_KIND_CATEGORIES,
    secondaryCategoryLabel: "Item status",
    allSecondaryCategoryLabel: "All statuses",
    secondaryCategories: DESK_STATE_CATEGORIES,
    moreWord: "earlier ones",
    singular: "case",
    plural: "cases",
  },
};
