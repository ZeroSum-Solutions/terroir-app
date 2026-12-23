import type { Balance, ReconciliationInput } from "@/domains/pilot/reconciliation/contract";

export type EvidenceKind = "movement" | "observation" | "event" | "link" | "unmapped" | "count" | "unknown";

export type EvidenceCitation = {
  id: string;
  kind: EvidenceKind;
  label: string;
  occurredAt: string | null;
  detail: string;
  href?: string;
};

/** What each count event itself recorded, and when. One count can be made of parts at different times. */
export type CountLines = ReadonlyMap<string, { occurredAt: string; detail: string }>;

export const CANDIDATE_LABELS: Record<Balance["candidates"][number]["kind"], string> = {
  sale_in_earlier_window: "Sale booked in earlier window",
  comp_in_earlier_window: "Comp recorded in earlier window",
  pour_in_earlier_window: "Pour recorded in earlier window",
  pour_after_cutoff: "Pour recorded after cutoff",
  receipt_reversed_after_cutoff: "Receipt reversed after cutoff",
  reversal_of_earlier_window: "Reversal of earlier-window entry",
  transfer_booked_in_earlier_window: "Transfer booked in earlier window",
  unmatched_pour: "Unlinked pour",
  void_or_refund: "Void or refund",
  duplicate_import: "Possible duplicate POS import",
  late_receipt: "Receipt recorded after cutoff",
  transfer_not_received: "Inbound transfer not yet received",
  unmapped_sale: "Unmapped POS sale with hint",
  wrong_package_or_vintage: "Possible package or vintage swap",
};

export const shortEvidenceId = (value: string) => value.slice(-8);

export function buildEvidenceIndex(input: ReconciliationInput, hrefPrefix?: string, countLines?: CountLines): Map<string, EvidenceCitation> {
  const map = new Map<string, EvidenceCitation>();
  const add = (entry: Omit<EvidenceCitation, "href">) => {
    map.set(entry.id, hrefPrefix ? { ...entry, href: `${hrefPrefix}${encodeURIComponent(entry.id)}` } : entry);
  };

  for (const m of input.movements) {
    const detail = m.kind === "receive" || m.kind === "transfer_in" || m.kind === "transfer_out"
      ? `${m.packageCount} pkg`
      : m.kind === "correction"
        ? `${m.deltaMl >= 0 ? "+" : ""}${m.deltaMl} ml`
        : m.kind === "reverse"
          ? `reverses ${shortEvidenceId(m.reversesMovementId)}`
          : `${m.quantityMl} ml`;
    add({ id: m.id, kind: "movement", label: `Movement: ${m.kind.replace(/_/g, " ")}`, occurredAt: m.occurredAt, detail });
  }
  for (const obs of input.observations) {
    const status = obs.financialStatus === "sale" ? "POS sale" : obs.financialStatus === "void" ? "POS void" : "POS refund";
    const ref = obs.sourceRef ? ` (${obs.sourceRef})` : "";
    add({
      id: obs.id, kind: "observation", label: `${status} · ${obs.sourceEventId}`,
      occurredAt: obs.occurredAt, detail: `${obs.quantityMl} ml · rev ${obs.sourceRevision}${ref}`,
    });
  }
  for (const ev of input.events) {
    const kindLabel = ev.kind === "pour" ? "Physical pour" : ev.kind === "waste" ? "Physical waste" : "Event undo";
    add({
      id: ev.id, kind: "event", label: `${kindLabel} · bottle ${shortEvidenceId(ev.bottleId)}`,
      occurredAt: ev.occurredAt, detail: `${ev.quantityMl} ml`,
    });
  }
  for (const link of input.links) {
    add({
      id: link.id, kind: "link", label: "Sale-to-pour link", occurredAt: link.linkedAt,
      detail: `links sale ${shortEvidenceId(link.observationId)} to pour ${shortEvidenceId(link.physicalEventId)} (counted once)`,
    });
  }
  for (const line of input.unmapped) {
    add({
      id: line.id, kind: "unmapped", label: `Unmapped ${line.financialStatus} · ${line.sourceEventId}`,
      occurredAt: line.occurredAt, detail: line.reason,
    });
    if (line.hint) {
      add({
        id: line.hint.id, kind: "unmapped", label: "Unmapped sale hint",
        occurredAt: line.occurredAt, detail: `${line.hint.quantityMl} ml hint`,
      });
    }
  }
  for (const pkg of input.packages) {
    for (const eventId of pkg.count.eventIds) {
      add({
        id: eventId, kind: "count", label: `Closing count event · ${shortEvidenceId(eventId)}`,
        ...(countLines?.get(eventId) ?? {
          occurredAt: pkg.count.countedAt,
          detail: `${pkg.count.sealedPackageCount} sealed + ${pkg.count.openMl} ml open`,
        }),
      });
    }
  }
  return map;
}

export function resolveCitations(
  ids: readonly string[],
  index: Map<string, EvidenceCitation>,
  hrefPrefix?: string,
): EvidenceCitation[] {
  const seen = new Set<string>();
  const out: EvidenceCitation[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(index.get(id) ?? {
      id, kind: "unknown", label: `Evidence ${shortEvidenceId(id)}`, occurredAt: null, detail: "Referenced evidence row",
      ...(hrefPrefix ? { href: `${hrefPrefix}${encodeURIComponent(id)}` } : {}),
    });
  }
  return out;
}
