import { normalizeKey, type RefRegistry } from "./ref-map";
import {
  asArray,
  copyEvidenceIds,
  copyPrimitive,
  copyRef,
  DENIED_FACT_LABEL_TOKENS,
  everyRow,
  isRecord,
  isToolPermitted,
  latestOf,
  overLongLists,
  registerEvidenceIds,
  registerId,
  requiredDataClassForTool,
  sanitizePrivateTitle,
  type Obj,
  type Scrubber,
} from "./title-sanitize";

export { isToolPermitted, requiredDataClassForTool, sanitizePrivateTitle };

const CATALOG_WINE_FIELDS = [
  "wine", "wineName", "name", "label", "producer", "producerName",
  "vintage", "vintageKind", "vintageYear", "packageKind", "packageLabel",
  "volumeMl", "matchQuality", "match", "region", "country", "varietal", "category",
];
const STOCK_GROUP_FIELDS = [
  "coverage", "wine", "place", "placeName", "bin", "sealedPackages", "openBottles",
  "openRemainingMl", "sealedPackagesAtLeast", "openBottlesAtLeast", "reason",
  "packageKind", "volumeMl", "vintage", "vintageYear",
];
const VARIANCE_PKG_FIELDS = [
  "status", "label", "vintageYear", "packageVolumeMl", "openingMl", "expectedMl",
  "countedMl", "varianceMl", "attributedMl", "unexplainedMl", "linkedCount", "reason", "message",
];
const VARIANCE_NULLABLE = new Set(["vintageYear", "expectedMl", "countedMl", "varianceMl", "attributedMl", "unexplainedMl"]);

export function collectToolRefs(toolName: string, parsed: Obj, registry: RefRegistry, privateIds: ReadonlySet<string>): void {
  const data = isRecord(parsed.data) ? parsed.data : null;
  if (!data) return;
  if (toolName === "catalog_search" || toolName === "catalog.find") {
    for (const k of ["id", "approvalId", "packageId", "wineId"]) registerId(data[k], registry, privateIds);
    for (const w of everyRow(data.wines)) {
      if (isRecord(w)) for (const k of ["id", "approvalId", "packageId", "wineId"]) registerId(w[k], registry, privateIds);
    }
    return;
  }
  if (toolName === "find_wines") {
    for (const w of everyRow(data.wines)) if (isRecord(w)) registerId(w.packageId, registry, privateIds);
    return;
  }
  if (toolName === "stock_on_hand") {
    for (const k of ["packageId", "wineId", "locationId"]) registerId(data[k], registry, privateIds);
    registerEvidenceIds(data.evidenceIds, registry, privateIds);
    for (const g of everyRow(data.groups)) {
      if (!isRecord(g)) continue;
      for (const k of ["packageId", "wineId", "locationId"]) registerId(g[k], registry, privateIds);
      registerEvidenceIds(g.evidenceIds, registry, privateIds);
    }
    return;
  }
  if (toolName === "explain_variance") {
    for (const pkg of everyRow(data.packages)) {
      if (!isRecord(pkg)) continue;
      for (const k of ["packageId", "wineId"]) registerId(pkg[k], registry, privateIds);
      registerEvidenceIds(pkg.evidenceIds, registry, privateIds);
      for (const c of everyRow(pkg.candidates)) if (isRecord(c)) registerEvidenceIds(c.evidenceIds, registry, privateIds);
      for (const cit of everyRow(pkg.citations)) if (isRecord(cit)) registerId(cit.id, registry, privateIds);
    }
    for (const cit of everyRow(data.topCitations)) if (isRecord(cit)) registerId(cit.id, registry, privateIds);
    return;
  }
  if (toolName === "describe_entity" || toolName === "screen_describe_entity") {
    registerId(data.id, registry, privateIds);
    return;
  }
  if (toolName === "bottle_history") {
    registerId(data.bottleId, registry, privateIds);
    if (isRecord(data.bottle)) for (const k of ["bottleId", "wineId", "locationId"]) registerId(data.bottle[k], registry, privateIds);
    for (const ev of everyRow(data.events)) {
      if (isRecord(ev)) for (const k of ["eventId", "locationId", "reversesEventId"]) registerId(ev[k], registry, privateIds);
    }
    return;
  }
  for (const listKey of ["receipts", "items", "deliveries"]) {
    for (const rec of everyRow(data[listKey])) {
      if (!isRecord(rec)) continue;
      for (const k of ["receiptId", "id", "correctsReceiptId"]) registerId(rec[k], registry, privateIds);
      for (const ln of everyRow(rec.lines)) if (isRecord(ln)) for (const k of ["packageId", "wineId"]) registerId(ln[k], registry, privateIds);
    }
  }
}

function projectCitation(cit: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  copyRef(out, cit, "id", registry);
  // Omit free-text `detail` so embedded POS source references never leave the app.
  for (const k of ["kind", "label", "occurredAt"]) copyPrimitive(out, cit, k, scrub, k === "occurredAt");
  return out;
}

function projectCatalogData(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  for (const k of ["asOf", "match", "matchQuality", "matched", "approvedPackages", "query", "limit", ...CATALOG_WINE_FIELDS]) {
    copyPrimitive(out, data, k, scrub, k === "vintageYear");
  }
  for (const k of ["id", "approvalId", "packageId", "wineId"]) copyRef(out, data, k, registry);
  if (Array.isArray(data.wines)) {
    out.wines = asArray(data.wines).filter(isRecord).map((w) => {
      const item: Obj = {};
      for (const k of ["id", "approvalId", "packageId", "wineId"]) copyRef(item, w, k, registry);
      for (const k of CATALOG_WINE_FIELDS) copyPrimitive(item, w, k, scrub, k === "vintageYear");
      return item;
    });
  }
  return out;
}

function projectStockData(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  for (const k of ["asOf", "coverageScope"]) copyPrimitive(out, data, k, scrub);
  for (const k of ["packageId", "wineId", "locationId"]) copyRef(out, data, k, registry);
  copyEvidenceIds(out, data, scrub);
  if (isRecord(data.uncountedBottles)) {
    const u: Obj = {};
    copyPrimitive(u, data.uncountedBottles, "count", scrub, true);
    out.uncountedBottles = u;
  }
  if (isRecord(data.totalsAtActivePlaces)) {
    const t: Obj = {};
    for (const k of ["sealedPackages", "openBottles", "openRemainingMl", "groups"]) copyPrimitive(t, data.totalsAtActivePlaces, k, scrub);
    out.totalsAtActivePlaces = t;
  }
  if (Array.isArray(data.groups)) {
    out.groups = asArray(data.groups).filter(isRecord).map((g) => {
      const item: Obj = {};
      for (const k of ["packageId", "wineId", "locationId"]) copyRef(item, g, k, registry);
      for (const k of STOCK_GROUP_FIELDS) copyPrimitive(item, g, k, scrub, k === "vintageYear");
      copyEvidenceIds(item, g, scrub);
      // The deliveries here that can't be counted yet, by the same references as the evidence.
      if (Array.isArray(g.setupNeeded)) item.setupNeeded = asArray(g.setupNeeded).filter((ref): ref is string => typeof ref === "string").map((ref) => scrub(ref));
      return item;
    });
  }
  return out;
}

function projectVarianceData(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  for (const k of ["status", "posIncluded", "openingAt", "cutoff", "unavailableReason", "unmappedCount"]) copyPrimitive(out, data, k, scrub);
  if (Array.isArray(data.packages)) {
    out.packages = asArray(data.packages).filter(isRecord).map((pkg) => {
      const item: Obj = {};
      for (const k of ["packageId", "wineId"]) copyRef(item, pkg, k, registry);
      for (const k of VARIANCE_PKG_FIELDS) copyPrimitive(item, pkg, k, scrub, VARIANCE_NULLABLE.has(k));
      copyEvidenceIds(item, pkg, scrub);
      if (Array.isArray(pkg.candidates)) {
        item.candidates = asArray(pkg.candidates).filter(isRecord).map((c) => {
          const co: Obj = {};
          for (const k of ["kind", "label", "attributedMl"]) copyPrimitive(co, c, k, scrub);
          copyEvidenceIds(co, c, scrub);
          return co;
        });
      }
      if (isRecord(pkg.otherCandidates)) {
        const others: Obj = {};
        for (const k of ["count", "attributedMl"]) copyPrimitive(others, pkg.otherCandidates, k, scrub);
        item.otherCandidates = others;
      }
      if (Array.isArray(pkg.citations)) item.citations = asArray(pkg.citations).filter(isRecord).map((c) => projectCitation(c, registry, scrub));
      return item;
    });
  }
  if (Array.isArray(data.topCitations)) out.topCitations = asArray(data.topCitations).filter(isRecord).map((c) => projectCitation(c, registry, scrub));
  return out;
}

function projectDescribeEntity(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  for (const k of ["described", "reason", "kind", "coverageScope"]) copyPrimitive(out, data, k, scrub);
  copyRef(out, data, "id", registry);
  if (typeof data.title === "string") out.title = sanitizePrivateTitle(scrub(data.title), data.kind === "delivery");
  if (isRecord(data.uncountedBottles)) {
    const u: Obj = {};
    copyPrimitive(u, data.uncountedBottles, "count", scrub, true);
    out.uncountedBottles = u;
  }
  if (Array.isArray(data.facts)) {
    out.facts = asArray(data.facts).filter(isRecord).flatMap((f) => {
      if (typeof f.label !== "string" || DENIED_FACT_LABEL_TOKENS.some((tok) => normalizeKey(f.label as string).includes(tok))) return [];
      const val = typeof f.value === "string" ? sanitizePrivateTitle(scrub(f.value), false)
        : typeof f.value === "number" && Number.isFinite(f.value) ? f.value : undefined;
      return val === undefined ? [] : [{ label: scrub(f.label), value: val }];
    });
  }
  return out;
}

function projectBottleOrReceiving(toolName: string, data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  if (toolName === "bottle_history") {
    for (const k of ["found", "asOf"]) copyPrimitive(out, data, k, scrub);
    copyRef(out, data, "bottleId", registry);
    if (typeof data.title === "string") out.title = sanitizePrivateTitle(scrub(data.title), false);
    if (isRecord(data.bottle)) {
      const b: Obj = {};
      for (const k of ["bottleId", "wineId", "locationId"]) copyRef(b, data.bottle, k, registry);
      for (const k of ["status", "remainingMl", "capacityMl", "retired", "place", "placeUnavailable"]) copyPrimitive(b, data.bottle, k, scrub, k === "place");
      if (typeof data.bottle.wine === "string") b.wine = sanitizePrivateTitle(scrub(data.bottle.wine), false);
      else if (data.bottle.wine === null) b.wine = null;
      if (typeof data.bottle.title === "string") b.title = sanitizePrivateTitle(scrub(data.bottle.title), false);
      out.bottle = b;
    }
    if (Array.isArray(data.events)) {
      out.events = latestOf(data.events).filter(isRecord).map((ev) => {
        const e: Obj = {};
        for (const k of ["eventId", "locationId", "reversesEventId"]) copyRef(e, ev, k, registry);
        for (const k of ["kind", "occurredAt", "changeMl", "remainingMlAfter", "statusAfter"]) copyPrimitive(e, ev, k, scrub);
        return e;
      });
    }
    if (isRecord(data.totals)) {
      const t: Obj = {};
      for (const k of ["events", "pouredMl", "wastedMl"]) copyPrimitive(t, data.totals, k, scrub);
      out.totals = t;
    }
    return out;
  }
  for (const k of ["asOf", "since"]) copyPrimitive(out, data, k, scrub);
  if (isRecord(data.totals)) {
    const t: Obj = {};
    for (const k of ["receipts", "packagesReceived", "reversedReceipts"]) copyPrimitive(t, data.totals, k, scrub);
    out.totals = t;
  }
  for (const listKey of ["receipts", "items", "deliveries"]) {
    if (!Array.isArray(data[listKey])) continue;
    out[listKey] = asArray(data[listKey]).filter(isRecord).map((rec) => {
      const r: Obj = {};
      for (const k of ["receiptId", "id", "correctsReceiptId"]) copyRef(r, rec, k, registry);
      for (const k of ["receivedAt", "reversed", "reversedAt", "packagesReceived"]) copyPrimitive(r, rec, k, scrub, k === "reversedAt");
      if (typeof rec.title === "string") r.title = sanitizePrivateTitle(scrub(rec.title), true);
      if (Array.isArray(rec.lines)) {
        r.lines = asArray(rec.lines).filter(isRecord).map((ln) => {
          const l: Obj = {};
          for (const k of ["packageId", "wineId"]) copyRef(l, ln, k, registry);
          if (typeof ln.wine === "string") l.wine = sanitizePrivateTitle(scrub(ln.wine), false);
          copyPrimitive(l, ln, "packageCount", scrub);
          return l;
        });
      }
      return r;
    });
  }
  return out;
}

/** A statement's words, which hold recorded values, and each source's kind and date. A source's id and free-text reference stay here. */
function projectStatements(value: unknown, scrub: Scrubber): Obj[] {
  return asArray(value).filter(isRecord).map((said) => {
    const out: Obj = {};
    for (const k of ["basis", "field"]) copyPrimitive(out, said, k, scrub);
    if (typeof said.text === "string") out.text = sanitizePrivateTitle(scrub(said.text));
    out.sources = asArray(said.sources).filter(isRecord).map((from) => {
      const source: Obj = {};
      for (const k of ["sourceKind", "observedAt"]) copyPrimitive(source, from, k, scrub);
      return source;
    });
    return out;
  });
}

function projectWineFacts(data: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const words = (value: unknown) => asArray(value).filter((item): item is string => typeof item === "string").map((item) => sanitizePrivateTitle(scrub(item)));
  const out: Obj = {};
  for (const k of ["asOf", "notAnswered", "winesInStock", "winesWithFacts", "matched", "labelOnly", "notConfirmed", "againstGuide", "fullyFits", "matchedNotOpen"]) copyPrimitive(out, data, k, scrub);
  for (const k of ["understood", "notUsed", "unclear", "didYouMean", "missing"]) out[k] = words(data[k]);
  if (isRecord(data.guide)) {
    const guide: Obj = {};
    for (const k of ["label", "version"]) copyPrimitive(guide, data.guide, k, scrub);
    out.guide = guide;
  }
  out.wines = asArray(data.wines).filter(isRecord).map((w) => {
    const item: Obj = {};
    copyRef(item, w, "packageId", registry);
    if (typeof w.wine === "string") item.wine = sanitizePrivateTitle(scrub(w.wine));
    for (const k of ["sealedPackages", "openBottles", "foundBy", "grapesUnclear"]) copyPrimitive(item, w, k, scrub);
    for (const k of ["matchedOnLabel", "unknown"]) item[k] = words(w[k]);
    for (const k of ["reasons", "cautions", "conflicts"]) item[k] = projectStatements(w[k], scrub);
    return item;
  });
  out.leftOut = asArray(data.leftOut).filter(isRecord).map((left) => {
    const item: Obj = {};
    for (const k of ["reason", "count"]) copyPrimitive(item, left, k, scrub);
    item.examples = words(left.examples);
    return item;
  });
  return out;
}

export function projectToolPayload(toolName: string, parsed: Obj, registry: RefRegistry, scrub: Scrubber): Obj {
  const out: Obj = {};
  for (const k of ["truncated", "refused", "note", "error", "code"]) copyPrimitive(out, parsed, k, scrub);
  if (isRecord(parsed.data)) {
    if (overLongLists(parsed.data)) out.truncated = true;
    if (toolName === "catalog_search" || toolName === "catalog.find") out.data = projectCatalogData(parsed.data, registry, scrub);
    else if (toolName === "find_wines") out.data = projectWineFacts(parsed.data, registry, scrub);
    else if (toolName === "stock_on_hand") out.data = projectStockData(parsed.data, registry, scrub);
    else if (toolName === "explain_variance") out.data = projectVarianceData(parsed.data, registry, scrub);
    else if (toolName === "describe_entity" || toolName === "screen_describe_entity") out.data = projectDescribeEntity(parsed.data, registry, scrub);
    else out.data = projectBottleOrReceiving(toolName, parsed.data, registry, scrub);
  }
  return out;
}
