import type { ToolScope } from "./context";
import { ToolRefusal } from "./contract";

/**
 * The data the read tools need, in the domain's own words. Adapters fill these
 * from the pilot ledger reads; the domain never sees a database client. Every
 * row carries its business and venue so the domain can re-check scope itself.
 */

export type VintageKind = "unknown" | "non_vintage" | "year";

export type WineIdentity = {
  wineId: string;
  packageId: string;
  producerName: string;
  wineName: string;
  vintageKind: VintageKind;
  vintageYear: number | null;
  volumeMl: number;
};

type Scoped = { businessId: string; venueId: string };

/** One sealed-stock balance: a lot at a place. Its count already includes sealed tracked bottles. */
export type StockLotRow = Scoped & {
  lotId: string;
  locationId: string;
  locationLabel: string;
  packageCount: number;
  identity: WineIdentity;
};

export type BottleStatus = "sealed" | "open" | "closed";

/** One tracked bottle. Closed bottles may appear and are not stock. */
export type StockBottleRow = Scoped & {
  bottleId: string;
  lotId: string;
  locationId: string;
  locationLabel: string;
  status: BottleStatus;
  remainingMl: number;
  capacityMl: number;
  identity: WineIdentity;
};

/**
 * One read of the venue's stock, taken once per turn. ADVISORY: it is never a
 * precondition for a quantity, because confirming a receiving proposal
 * rechecks the catalog and the proposal's basis, not these balances (see
 * STOCK_ADVISORY_NOTE in ./contract.ts).
 */
export type StockSnapshot = { lots: StockLotRow[]; bottles: StockBottleRow[]; observedAt: string };

/** Tracked bottles at places a stock read did not see: a count, or null when it could not be counted. */
export type UnseenCount = { count: number } | { count: null };

export interface StockReadPort {
  readStock(scope: ToolScope): Promise<StockSnapshot>;
  /**
   * How many live tracked bottles (sealed or open, not retired) of this venue,
   * and of this wine when given, sit at places outside `seenLocationIds`: ones
   * the stock read did not see, such as a place that was switched off. One
   * exact count request that returns no rows. `{ count: null }` when more than
   * `UNSEEN_CHECK_MAX_PLACES` places were seen: then no request is sent. The
   * count says nothing about sealed packages without tracked bottles.
   */
  countUnseenBottles(scope: ToolScope, filter: { wineId?: string }, seenLocationIds: string[]): Promise<UnseenCount>;
  /**
   * Refuses when the caller's access ended, or was away for a while, since `readStock` began. Lost access turns every
   * read into no rows, which would pass for an empty venue. Asked after a tool's last read.
   */
  confirmAccess(scope: ToolScope): Promise<void>;
}

/** `BOTTLE_EVENT_KINDS` of custody, which tool code may not import. A test keeps the two the same. */
export const TOOL_BOTTLE_EVENT_KINDS = ["open", "pour", "waste", "close", "undo", "count", "move", "write_off"] as const;
export type BottleEventKind = (typeof TOOL_BOTTLE_EVENT_KINDS)[number];

export type BottleEventRow = {
  eventId: string;
  kind: BottleEventKind;
  occurredAt: string;
  recordedAt: string;
  locationId: string;
  beforeMl: number;
  afterMl: number;
  statusAfter: BottleStatus;
  reversesEventId: string | null;
};

/**
 * A bottle and its history, oldest event first. `place` is null when the bottle
 * is retired, and also when it is not retired but its place could not be read
 * (the place view leaves out a bottle whose location it cannot show, such as an
 * inactive one): then `placeUnavailable` is true and `identity` is null.
 */
export type BottleRecord = Scoped & {
  bottleId: string;
  lotId: string;
  wineId: string;
  status: BottleStatus;
  remainingMl: number;
  capacityMl: number;
  retired: boolean;
  place: { locationId: string; label: string } | null;
  /** Set only for a bottle that is not retired and has no readable place. */
  placeUnavailable?: true;
  identity: WineIdentity | null;
  events: BottleEventRow[];
  observedAt: string;
};

export interface BottleReadPort {
  /** Null when no such bottle exists in this scope. */
  readBottle(scope: ToolScope, bottleId: string): Promise<BottleRecord | null>;
}

/** Who took a receipt back and why, and what became of a count of it. Never an email address. */
export type ReceiptCorrectionNote = {
  reason: string;
  by: "you" | "owner" | "manager" | "receiver" | "server" | "custom";
  /** What had been counted before the correction; null when nobody had counted it. */
  countedPackages: number | null;
  /** The count was carried over to the receipt that replaced this one. */
  countKept: boolean;
};

/**
 * One received package line of one receipt. `sourceRef` is free text a person
 * typed (often an invoice reference, which can carry a price), so tools show it
 * only to an actor who may see cost.
 */
export type ReceiptLineRow = Scoped & {
  receiptId: string;
  packageId: string;
  sourceRef: string;
  receivedAt: string;
  correctsReceiptId: string | null;
  packageCount: number;
  volumeMl: number;
  producerName: string;
  wineName: string;
  vintageKind: VintageKind;
  vintageYear: number | null;
  reversed: boolean;
  reversedAt: string | null;
  /** The ledger event that reversed this receipt; set exactly when `reversed`. */
  correctionEventId: string | null;
  /** Set on a reversed receipt, and on one that replaced another. "unread" when the read failed. */
  correction?: { note: ReceiptCorrectionNote | null; carriedPackages: number | null } | "unread";
};

/** The receipts a tool needs: those received since a moment, or one receipt. */
export type ReceiptBound = { since: string } | { receiptId: string };

export interface ReceivingReadPort {
  /**
   * Every receipt line in the bound, one read, with no line limit. Without a bound it is the whole venue, which
   * no tool asks for. Tools read twice and compare before they count.
   */
  readReceiptLines(scope: ToolScope, bound?: ReceiptBound): Promise<{ rows: ReceiptLineRow[]; observedAt: string }>;
}

export type CostComponentKind = "product" | "tax" | "freight" | "discount" | "deposit" | "duty" | "other";

/** One recorded money component of a receipt. `amountMinor` is null when it was not normalized. */
export type ReceiptCostRow = Scoped & {
  costId: string;
  receiptId: string;
  receiptLineId: string | null;
  component: CostComponentKind;
  basis: "per_package" | "line_total" | "document_total";
  amountMinor: string | null;
  currency: string;
  recordedAt: string;
};

export interface ReceiptCostPort {
  /**
   * At most `limit` rows for these receipts; `truncated` when more exist. A cut
   * can stop part-way through a receipt, so `completeReceiptIds` names the
   * receipts whose every row was read (none of them, or all of them, may have
   * rows). Only those may be reported as a receipt's whole cost, or as "no cost
   * recorded". Only called when cost is visible.
   */
  readCosts(scope: ToolScope, receiptIds: string[], limit: number):
    Promise<{ rows: ReceiptCostRow[]; truncated: boolean; completeReceiptIds: string[] }>;
}

export type CatalogEntryRow = Scoped & WineIdentity & {
  approvalId: string;
  packageKind: string;
  countryCode: string | null;
};

export interface CatalogReadPort {
  /** Approvals for one package at this venue. */
  readPackage(scope: ToolScope, packageId: string): Promise<CatalogEntryRow[]>;
  /** At most `limit` approvals of one wine at this venue; `truncated` when more exist. */
  readWine(scope: ToolScope, wineId: string, limit: number): Promise<{ rows: CatalogEntryRow[]; truncated: boolean }>;
  /**
   * Every approval at this venue, the whole list. The tool matches over it when
   * there is no name word to search for, or when `searchCandidates` is missing
   * or finds too many. A read that cannot be completed throws.
   */
  listApproved(scope: ToolScope): Promise<CatalogEntryRow[]>;
  /**
   * Approvals at this venue the name matcher could keep for these query words
   * (`searchWords` output), found in the database: a superset, never fewer,
   * so the matcher run over them gives the same answer as over every row
   * (migration 0173). `approvedPackages` is the venue's whole approved count.
   * `null` when more than `limit` rows are candidates, or when the search is
   * unavailable (it timed out, or the database does not have it yet); a
   * refusal of the caller's access throws. Optional: a port without it is
   * read in full.
   */
  searchCandidates?(scope: ToolScope, words: readonly string[], limit: number): Promise<CatalogCandidates | null>;
}

/** The rows `searchCandidates` found, and how many approvals the venue has in all. */
export type CatalogCandidates = { rows: CatalogEntryRow[]; approvedPackages: number };

export type VarianceCitation = { id: string; kind: string; label: string; occurredAt: string | null; detail: string };
export type VarianceCandidate = { kind: string; label: string; attributedMl: number; evidenceIds: string[] };
export type VariancePackageRow = Scoped & (
  | {
    status: "available"; packageId: string; wineId: string; label: string; vintageYear: number | null;
    packageVolumeMl: number; openingMl: number; expectedMl: number; countedMl: number; varianceMl: number;
    attributedMl: number; unexplainedMl: number; linkedCount: number;
    candidates: VarianceCandidate[]; citations: VarianceCitation[];
  }
  | {
    status: "unavailable"; packageId: string; wineId: string; label: string; vintageYear: number | null;
    packageVolumeMl: number; countedMl: number | null; reason: string; message: string; citations: VarianceCitation[];
  }
);
export type VarianceSnapshot = Scoped & {
  status: "available" | "partial" | "unavailable"; posIncluded: boolean; openingAt: string; cutoff: string;
  observedAt: string; unavailableReason?: string; packages: VariancePackageRow[]; unmappedCount: number | null;
  unmappedPosStatus?: "complete" | "unavailable";
};
export type VarianceQuery = { packageId?: string; openingAt?: string; cutoff?: string; includePos: boolean };
export interface VarianceReadPort {
  readVariance(scope: ToolScope, query: VarianceQuery): Promise<VarianceSnapshot>;
}

type NamedPackage = Pick<WineIdentity, "packageId" | "producerName" | "wineName" | "vintageKind" | "vintageYear" | "volumeMl">;
export type WineFactField = "style" | "sweetness" | "body" | "grapes";
/** Where a recorded wine fact came from. Its free-text reference is left out on purpose: a person typed it. */
export type WineFactSource = { assertionId: string; sourceKind: "owner_label" | "owner_tasting" | "producer_document"; observedAt: string };
/** `recorded` is a recorded fact, `pairing_guide` a general rule applied to one, `label` only what the label says. */
export type WineStatement = { basis: "recorded" | "pairing_guide" | "label"; text: string; sources: WineFactSource[] };
export type FoundWineRow = Scoped & NamedPackage & {
  sealedPackages: number; openBottles: number;
  foundBy: "recorded_facts" | "label_only"; matchedOnLabel: string[];
  reasons: WineStatement[]; cautions: WineStatement[];
  /** Facts the sources disagree about. */
  conflicts: { field: WineFactField; text: string; sources: WineFactSource[] }[];
  /** Not recorded at all. */
  unknown: WineFactField[]; grapesUnclear: boolean;
};
export type WineLeftOutRow = Scoped & NamedPackage & {
  reason: "facts_not_recorded" | "vintage_unknown" | "grapes_unclear" | "refused_on_label" | "sources_disagree" | "recorded_otherwise" | "does_not_suit" | "not_the_name";
  /** The recorded facts the reason rests on. Empty when it rests on the label, or on nothing being recorded. */
  sources: WineFactSource[];
};
/** Wines in stock ranked for one request, best first. `missing`: a vintage or size none has, so `wines` are the closest.
 * `unchecked`: words that do more than ask and that nothing here could check. With one, `wines` don't answer the whole question. */
export type WineFindings = Scoped & {
  observedAt: string; winesInStock: number; winesWithFacts: number;
  understood: string[]; notUsed: string[]; unclear: string[]; didYouMean: string[]; unchecked: string[];
  guide: { label: string; version: number } | null; missing: string[];
  wines: FoundWineRow[]; leftOut: WineLeftOutRow[];
};
export interface WineKnowledgeReadPort {
  findWines(scope: ToolScope, query: string): Promise<WineFindings>;
}

/** What a loss entry is: stock written off, wine wasted from an open bottle, or wine given away. */
export type LossKind = "write_off" | "waste" | "comp";

/** One recorded loss. `reason` is a fixed reason for a write-off or a comp and null for waste. `note` is free text a person typed. */
export type LossEntryRow = Scoped & {
  eventId: string; bottleId: string; kind: LossKind; reason: string | null; note: string | null;
  occurredAt: string; volumeMl: number; wholeBottle: boolean; identity: WineIdentity;
};
/** The database's own total for one kind and reason over the whole period, whatever the list shows. */
export type LossTotalRow = { kind: LossKind; reason: string | null; entries: number; wholeBottles: number; volumeMl: number };
export type LossesSnapshot = Scoped & {
  from: string; to: string; entryCount: number; totals: LossTotalRow[]; entries: LossEntryRow[]; truncated: boolean; observedAt: string;
};
export interface LossesReadPort {
  /** From is included, to is not. At most `limit` entries, the latest ones; totals always cover the whole period. */
  readLosses(scope: ToolScope, range: { from: string; to: string; limit: number }): Promise<LossesSnapshot>;
}

/** When one open bottle was opened; null when no opening is on record, which is unknown and never new. */
export type BottleOpeningRow = Scoped & { bottleId: string; openedAt: string | null };
export interface BottleOpeningPort {
  /** One row per bottle asked about, empty ones included. */
  readOpenings(scope: ToolScope, bottleIds: string[]): Promise<{ rows: BottleOpeningRow[]; observedAt: string }>;
}
/** `OPEN_BOTTLE_CHECK_DAYS` of custody, which tool code may not import. A test keeps the two the same. */
export const TOOL_OPEN_CHECK_DAYS = 3;

export type PlaceKind = "venue" | "room" | "bin";
export type PlaceRow = Scoped & { placeId: string; parentId: string | null; kind: PlaceKind; name: string; active: boolean };
export interface PlacesReadPort {
  /**
   * Every place of the venue the person may read (the database hides switched-off ones from a person, so they usually
   * are not here), and what this person's own grants let them do with places.
   */
  readPlaces(scope: ToolScope): Promise<{
    rows: PlaceRow[]; observedAt: string; permissions?: { managePlaces: boolean; placeSealed: boolean };
  }>;
}

/** The venue's settings. A null value is one nobody chose: never filled in. The currency is deliberately not here. */
export type VenueSettingsRow = Scoped & {
  settingsVersion: number; timeZone: string | null; dayStartHour: number | null; updatedAt: string | null; canEdit: boolean;
};
export interface VenueSettingsReadPort {
  readSettings(scope: ToolScope): Promise<{ row: VenueSettingsRow; observedAt: string }>;
}

export type ToolPorts = {
  stock: StockReadPort;
  bottles: BottleReadPort;
  receiving: ReceivingReadPort;
  costs: ReceiptCostPort;
  catalog: CatalogReadPort;
  variance?: VarianceReadPort;
  wineKnowledge?: WineKnowledgeReadPort;
  losses?: LossesReadPort;
  openings?: BottleOpeningPort;
  places?: PlacesReadPort;
  settings?: VenueSettingsReadPort;
  now: () => Date;
};

/** The domain's own scope check. A port that hands back a foreign row stops the tool. */
export function assertScoped(scope: ToolScope, rows: readonly Scoped[]): void {
  for (const row of rows) {
    if (row.businessId.toLowerCase() !== scope.businessId || row.venueId.toLowerCase() !== scope.venueId) {
      throw new ToolRefusal("scope_mismatch", "A record from another venue was returned and refused.");
    }
  }
}
