import { posSourceFamily } from "./mapping-source-family";
import type { PosWorkspace } from "./contract";

type Observation = PosWorkspace["observations"][number];
type Pour = PosWorkspace["events"][number];
type Link = PosWorkspace["links"][number];
export const POS_EXCEPTION_FILTERS = ["all", "unlinked_sales", "unmatched_pours", "reversed_links", "ambiguous_revisions", "commercial_status", "undone_pours"] as const;
export type PosExceptionFilter = typeof POS_EXCEPTION_FILTERS[number];
export type PosEvidenceRow = {
  key: string;
  occurredAt: string;
  classification: "unlinked_sale" | "linked_sale" | "reversed_link" | "ambiguous_revision" | "commercial_status" | "unmatched_pour" | "undone_pour" | "comped_pour";
  observation?: Observation;
  pour?: Pour;
  link?: Link;
  reasons: string[];
};
export const COMPED_POUR_REASON = "This physical pour was recorded as given away. No commercial sale is expected for it.";
export type PosExceptions = { status: "available"; rows: PosEvidenceRow[]; counts: Record<PosExceptionFilter, number> } | { status: "unavailable"; reason: string };

// Revisions are opaque identities. Neither occurrence nor recording time establishes
// supersession. The current read contract has no authoritative predecessor relation.
function sourceIdentity(o: Observation) { return JSON.stringify([posSourceFamily(o.sourceSystem), o.sourceEventId]); }
function compareRows(a: PosEvidenceRow, b: PosEvidenceRow) {
  const delta = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
  const aId = a.observation?.id ?? a.pour!.id, bId = b.observation?.id ?? b.pour!.id;
  return delta || (aId < bId ? -1 : aId > bId ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}
function unique<T extends { id: string }>(values: T[]) {
  const rows = new Map<string, T>();
  for (const row of values) {
    const old = rows.get(row.id);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) throw new Error("Conflicting immutable evidence.");
    rows.set(row.id, row);
  }
  return [...rows.values()];
}
export function filterPosExceptions(summary: Extract<PosExceptions, { status: "available" }>, filter: PosExceptionFilter) {
  return summary.rows.filter(row => filter === "all"
    || filter === "unlinked_sales" && row.classification === "unlinked_sale"
    || filter === "unmatched_pours" && row.classification === "unmatched_pour"
    || filter === "reversed_links" && !!row.link && !!row.pour?.undone
    || filter === "ambiguous_revisions" && row.classification === "ambiguous_revision"
    || filter === "commercial_status" && !!row.observation && row.observation.financialStatus !== "sale"
    || filter === "undone_pours" && row.classification === "undone_pour");
}
export function buildPosExceptions(workspace: PosWorkspace): PosExceptions {
  if (!workspace.permission) return { status: "unavailable", reason: "POS reconciliation access is not assigned. No commercial rows were read." };
  try {
    const observations = unique(workspace.observations), pours = unique(workspace.events), links = unique(workspace.links);
    const observationIds = new Set(observations.map(o => o.id)), pourById = new Map(pours.map(e => [e.id, e]));
    const linkByObservation = new Map<string, Link>(), linkedPours = new Set<string>();
    for (const link of links) {
      if (!observationIds.has(link.observationId) || !pourById.has(link.physicalEventId) || linkByObservation.has(link.observationId) || linkedPours.has(link.physicalEventId)) throw new Error("Incomplete link evidence.");
      linkByObservation.set(link.observationId, link); linkedPours.add(link.physicalEventId);
    }
    const revisions = new Map<string, Set<string>>();
    const externalIds = new Set<string>();
    for (const o of observations) {
      const identity = sourceIdentity(o), revisionIdentity = JSON.stringify([identity, o.sourceRevision]);
      if (externalIds.has(revisionIdentity)) throw new Error("Duplicate source revision identity.");
      externalIds.add(revisionIdentity);
      const group = revisions.get(identity) ?? new Set<string>(); group.add(o.sourceRevision); revisions.set(identity, group);
    }
    const scopeKey = [workspace.actorUserId, workspace.scope.actorId, workspace.scope.tenantId, workspace.scope.venueId];
    const rows: PosEvidenceRow[] = observations.map(o => {
      const link = linkByObservation.get(o.id), pour = link ? pourById.get(link.physicalEventId) : undefined;
      const ambiguous = revisions.get(sourceIdentity(o))!.size > 1;
      const classification = ambiguous ? "ambiguous_revision" : o.financialStatus !== "sale" ? "commercial_status" : pour?.undone ? "reversed_link" : link ? "linked_sale" : "unlinked_sale";
      const reasons: string[] = [];
      if (ambiguous) reasons.push("Multiple opaque source revisions; current revision and superseded records cannot be established. No sale is suggested for linking.");
      if (o.financialStatus !== "sale") reasons.push("Commercial status only; no stock restoration");
      if (pour?.undone) reasons.push("The linked physical pour was later undone. This discrepancy does not infer a commercial void, refund or another stock effect.");
      if (!ambiguous && o.financialStatus === "sale" && !link) reasons.push("Unlinked commercial sale: no immutable physical pour link is recorded.");
      if (link && !pour?.undone) reasons.push("Linked commercial evidence: the existing physical pour remains recorded.");
      return { key: JSON.stringify([...scopeKey, "observation", o.id]), occurredAt: o.occurredAt, classification, observation: o, pour, link, reasons };
    });
    for (const pour of pours) if (!linkedPours.has(pour.id)) rows.push({ key: JSON.stringify([...scopeKey, "pour", pour.id]), occurredAt: pour.occurredAt, classification: pour.undone ? "undone_pour" : pour.comped ? "comped_pour" : "unmatched_pour", pour, reasons: [pour.undone ? "This physical pour was undone and has no commercial link. It is not an unmatched active pour." : pour.comped ? COMPED_POUR_REASON : "Unmatched physical pour: no immutable commercial observation link is recorded. Matching format or volume alone does not establish a sale."] });
    rows.sort(compareRows);
    const summary: Extract<PosExceptions, { status: "available" }> = { status: "available", rows, counts: Object.fromEntries(POS_EXCEPTION_FILTERS.map(filter => [filter, 0])) as Record<PosExceptionFilter, number> };
    for (const filter of POS_EXCEPTION_FILTERS) summary.counts[filter] = filterPosExceptions(summary, filter).length;
    return summary;
  } catch { return { status: "unavailable", reason: "Reconciliation evidence is inconsistent or incomplete. Exception counts are unavailable; reload the scoped evidence." }; }
}
export function actionablePosSales(workspace: PosWorkspace) {
  const summary = buildPosExceptions(workspace);
  return summary.status === "available" ? summary.rows.flatMap(row => row.classification === "unlinked_sale" && row.observation ? [row.observation] : []) : [];
}
export function matchingPosPours(workspace: PosWorkspace, observationId: string) {
  const summary = buildPosExceptions(workspace);
  if (summary.status !== "available") return [];
  const observation = summary.rows.find(row => row.classification === "unlinked_sale" && row.observation?.id === observationId)?.observation;
  if (!observation) return [];
  return summary.rows.flatMap(row => row.classification === "unmatched_pour" && row.pour?.packageId === observation.packageId && row.pour.quantityMl === observation.quantityMl ? [row.pour] : []);
}
