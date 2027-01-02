"use client";

import { ExternalLink, PackageOpen, Wine } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { INPUT } from "../../setup/setup-api";
import type { OpeningLedgerDiff } from "./scene-diff";
import { barrelMetaSchema, type BarrelMeta, type CaseMeta, type OpeningGeometry, type SlotPlacementSummary } from "./scene-types";
import styles from "./twin.module.css";

const EMPTY_BARREL_DRAFT: BarrelMeta = {
  lotName: "",
  vintage: "",
  cooperage: "",
  capacityLiters: 228,
  fillPercent: 100,
  notes: "",
};

function depthLabel(depthLayers: number, place: number | null): string | null {
  if (place === null || depthLayers <= 1) return null;
  if (depthLayers === 2) return place === 1 ? "Front" : "Back";
  return place === 1 ? "Front" : place === 2 ? "Middle" : "Back";
}

export type TwinInspectorProps = {
  opening: OpeningGeometry;
  bottles: readonly SlotPlacementSummary[];
  diff: OpeningLedgerDiff | undefined;
  tenantId: string | null;
  isStudioSample?: boolean;
  barrel: BarrelMeta | undefined;
  caseMeta: CaseMeta | undefined;
  onUpdateBarrel: (key: string, next: BarrelMeta) => void;
  onUpdateCase: (key: string, next: CaseMeta) => void;
  onOpenSlotSheet?: (row: number, column: number) => void;
  onClearSelection: () => void;
};

/**
 * Context-aware 3D inspection card for the active bottle, shelf bay, diamond bin,
 * wooden case (with interactive 3D lid toggle), or oak barrel cask.
 * Never invents unrecorded barrel/case facts on live cellars; validates all edits cleanly.
 */
export function TwinInspector({
  opening,
  bottles,
  diff,
  tenantId,
  isStudioSample = false,
  barrel,
  caseMeta,
  onUpdateBarrel,
  onUpdateCase,
  onOpenSlotSheet,
  onClearSelection,
}: TwinInspectorProps) {
  const [editingBarrel, setEditingBarrel] = useState(false);
  const [draftBarrel, setDraftBarrel] = useState<BarrelMeta>(barrel ?? EMPTY_BARREL_DRAFT);
  const [draftError, setDraftError] = useState<string | null>(null);

  const statusBadge = (() => {
    if (isStudioSample) return <span className={styles.badgeHold}>Sample wines</span>;
    if (!diff || diff.status === "unconfirmed") return <span className={styles.badgeHold}>Photo not confirmed</span>;
    if (diff.status === "matched") return <span className={styles.badgeReady}>Photo matches cellar</span>;
    if (diff.status === "moved") return <span className={styles.badgeHold}>{diff.note ?? "Moved"}</span>;
    if (diff.status === "removed") return <span className={styles.badgeRisk}>{diff.note ?? "Taken out since photo"}</span>;
    if (diff.status === "partial") return <span className={styles.badgeHold}>{diff.note ?? "Updated since photo"}</span>;
    if (diff.status === "replaced") return <span className={styles.badgeRisk}>{diff.note ?? "Differs from photo"}</span>;
    return <span className={styles.badgeHold}>{diff.note ?? "Placed after photo"}</span>;
  })();

  const caseSlotBase = caseMeta?.format === "6x750ml" || caseMeta?.format === "6x1500ml"
    ? 6
    : caseMeta?.format === "3x1500ml"
      ? 3
      : 12;
  const caseSlotTotal = Math.max(caseSlotBase, bottles.length);
  const canManageLive = !isStudioSample && opening.linkedAddress !== null && Boolean(onOpenSlotSheet);
  const canToggleSample = isStudioSample && Boolean(onOpenSlotSheet) && opening.kind !== "barrel";

  function saveBarrelDraft() {
    const parsed = barrelMetaSchema.safeParse(draftBarrel);
    if (!parsed.success) {
      setDraftError("Enter a cask lot name (1–80 characters) and valid capacity (1–20,000 L).");
      return;
    }
    setDraftError(null);
    onUpdateBarrel(opening.key, parsed.data);
    setEditingBarrel(false);
  }

  function toggleCaseLid() {
    const base: CaseMeta = caseMeta ?? { sealed: false, format: "12x750ml", lidOpen: false, labelText: "Wooden case" };
    onUpdateCase(opening.key, { ...base, lidOpen: !base.lidOpen, sealed: base.lidOpen ? base.sealed : false });
  }

  function toggleCaseSeal() {
    const base: CaseMeta = caseMeta ?? { sealed: false, format: "12x750ml", lidOpen: false, labelText: "Wooden case" };
    const nextSealed = !base.sealed;
    onUpdateCase(opening.key, { ...base, sealed: nextSealed, lidOpen: nextSealed ? false : base.lidOpen });
  }

  return (
    <section className={styles.inspectorCard} aria-label={`Inspecting ${opening.label}`}>
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="grid gap-2xs">
          <div className="flex flex-wrap items-center gap-xs">
            <h3 className="font-serif text-subheading">{opening.label}</h3>
            {statusBadge}
          </div>
          <p className="text-body-sm text-ink-soft">
            {opening.kind === "barrel"
              ? "Cellar barrel / cask note (kept separate from sealed bottle stock)."
              : opening.kind === "case"
                ? `${caseMeta ? (caseMeta.sealed ? `Sealed OWC · ${caseMeta.format}` : `Opened case · ${caseMeta.format}`) : "Case details not described yet"} · ${bottles.length} bottle(s) recorded.`
                : opening.pile
                  ? `Pile bin · ${bottles.length} of ${opening.holds} bottle(s)`
                  : `Row ${opening.row}, column ${opening.column} · ${bottles.length} of ${opening.holds} slot(s)`}
          </p>
          {!isStudioSample && opening.linkedAddress === null ? (
            <p className="text-body-sm text-ink-soft">
              This cutout zone or imported bin is not linked to a canonical rack row yet. Edit your unit rows to manage live stock here.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-xs">
          {canManageLive && opening.linkedAddress ? (
            <PressButton size="sm" tone="secondary" onClick={() => onOpenSlotSheet?.(opening.linkedAddress!.row, opening.linkedAddress!.column)}>
              Manage bottles
            </PressButton>
          ) : null}
          {canToggleSample ? (
            <PressButton size="sm" tone="secondary" onClick={() => onOpenSlotSheet?.(opening.row, opening.column)}>
              {bottles.length > 0 ? "Remove sample bottle" : "Add sample bottle"}
            </PressButton>
          ) : null}
          <PressButton size="sm" onClick={onClearSelection}>Done</PressButton>
        </div>
      </div>

      {opening.kind === "case" ? (
        <div className="grid gap-sm">
          <div className="flex flex-wrap items-center gap-xs">
            <PressButton size="sm" tone="secondary" onClick={toggleCaseLid}>
              <PackageOpen size={15} aria-hidden="true" />
              <span>{caseMeta?.lidOpen ? "Close case lid in 3D" : "Open case lid in 3D"}</span>
            </PressButton>
            <PressButton size="sm" onClick={toggleCaseSeal}>
              {caseMeta?.sealed ? "Mark seal broken" : "Mark OWC intact"}
            </PressButton>
          </div>
          {caseMeta?.lidOpen ? (
            <div className={styles.caseTray} aria-label="Recorded bottles inside this wooden case">
              {Array.from({ length: caseSlotTotal }, (_, idx) => {
                const numbered = bottles.find((b) => b.address.place === idx + 1) ?? (bottles[idx]?.address.place === null ? bottles[idx] : undefined);
                return (
                  <div key={idx} className={styles.caseSlot}>
                    <span className="font-medium">#{idx + 1}</span>
                    <span className="text-ink-soft wrap-anywhere">
                      {numbered ? `${numbered.producerName} ${numbered.vintageLabel}` : "Empty"}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {opening.kind === "barrel" ? (
        <div className="grid gap-sm">
          {!editingBarrel ? (
            <div className="grid gap-xs text-control">
              {barrel ? (
                <>
                  <p className="font-medium">{barrel.lotName}{barrel.vintage ? ` (${barrel.vintage})` : ""}</p>
                  <p className="text-body-sm text-ink-soft">
                    {barrel.cooperage || "Cooperage not specified"} · {barrel.capacityLiters} L ({Math.round((barrel.capacityLiters * barrel.fillPercent) / 75)} × 750 ml eq., {barrel.fillPercent}% full)
                  </p>
                  {barrel.notes ? <p className="text-body-sm">{barrel.notes}</p> : null}
                </>
              ) : (
                <p className="text-body-sm text-ink-soft">Barrel details not described yet.</p>
              )}
              <div>
                <PressButton size="sm" onClick={() => { setDraftBarrel(barrel ?? EMPTY_BARREL_DRAFT); setDraftError(null); setEditingBarrel(true); }}>
                  {barrel ? "Edit barrel details" : "Describe barrel"}
                </PressButton>
              </div>
            </div>
          ) : (
            <div className="grid gap-sm sm:grid-cols-2">
              <label className="grid gap-2xs text-body-sm">
                <span>Lot / cuvée</span>
                <input className={INPUT} maxLength={80} value={draftBarrel.lotName} onChange={(e) => setDraftBarrel({ ...draftBarrel, lotName: e.target.value })} />
              </label>
              <label className="grid gap-2xs text-body-sm">
                <span>Vintage</span>
                <input className={INPUT} maxLength={16} value={draftBarrel.vintage} onChange={(e) => setDraftBarrel({ ...draftBarrel, vintage: e.target.value })} />
              </label>
              <label className="grid gap-2xs text-body-sm">
                <span>Cooperage &amp; toast</span>
                <input className={INPUT} maxLength={60} value={draftBarrel.cooperage} onChange={(e) => setDraftBarrel({ ...draftBarrel, cooperage: e.target.value })} />
              </label>
              <label className="grid gap-2xs text-body-sm">
                <span>Capacity (liters)</span>
                <input
                  type="number"
                  min={1}
                  max={20000}
                  className={INPUT}
                  value={draftBarrel.capacityLiters}
                  onChange={(e) => setDraftBarrel({ ...draftBarrel, capacityLiters: Number(e.target.value) || 0 })}
                />
              </label>
              {draftError ? <p role="alert" className="rounded-md bg-risk-wash p-xs text-body-sm text-risk-ink sm:col-span-2">{draftError}</p> : null}
              <div className="flex flex-wrap gap-xs sm:col-span-2">
                <PressButton size="sm" tone="secondary" onClick={saveBarrelDraft}>Save barrel</PressButton>
                <PressButton size="sm" onClick={() => { setDraftError(null); setEditingBarrel(false); }}>Cancel</PressButton>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {bottles.length === 0 ? (
        opening.kind !== "barrel" ? (
          <p className="text-body-sm text-ink-soft">
            {diff?.status === "removed"
              ? "This opening was occupied when photographed and is now empty in your cellar."
              : "Empty opening."}
          </p>
        ) : null
      ) : (
        <ul className="grid gap-xs">
          {bottles.map((item) => {
            const depthWord = depthLabel(opening.depthLayers, item.address.place);
            const historyHref = tenantId ? `/pilot/bottles?id=${encodeURIComponent(item.bottleId)}&tenantId=${encodeURIComponent(tenantId)}` : null;
            return (
              <li key={item.bottleId} className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-rule bg-surface p-sm">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-xs text-control font-medium wrap-anywhere">
                    <Wine size={15} aria-hidden="true" />
                    <span>{item.producerName} — {item.wineName}</span>
                  </p>
                  <p className="text-body-sm text-ink-soft">
                    {item.vintageLabel} · {item.volumeMl} ml{depthWord ? ` · ${depthWord}` : ""}
                  </p>
                </div>
                {historyHref ? (
                  <Link href={historyHref} onClick={guarded(historyHref)} className="inline-flex min-h-11 items-center gap-xs px-xs text-body-sm font-medium underline focus-ring">
                    <span>Bottle history</span>
                    <ExternalLink size={14} aria-hidden="true" />
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
