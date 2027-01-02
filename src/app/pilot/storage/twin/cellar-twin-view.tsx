"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import type { StorageRead } from "@/domains/pilot/storage/port";
import { photoSource } from "../../media/photo";
import { START } from "../photo-fit";
import type { Opening } from "../slot-grid";
import type { UnitPhoto } from "../unit/photo-stage";
import { buildCutoutAnalysis, detectStructureFromRectified, rectifyPhotoBuffer } from "./cutout-analyzer";
import { parseFitJson } from "./fit-import";
import { buildOpeningGeometries, nextNonOverlappingZoneBounds, rowLayoutFingerprint } from "./openings";
import { decodeSameOriginPhoto, type DecodedCellarPhoto } from "./photo-decode";
import { RoomComposer } from "./room-composer";
import { confirmedEmptyKeysFromSnapshot, reconcilePhotoWithLedger, snapshotFromBottles } from "./scene-diff";
import {
  ensureTwinSessionCleanup,
  exportSanitizedScene,
  forgetTwinScene,
  importSanitizedScene,
  loadTwinScene,
  saveTwinScene,
} from "./scene-store";
import {
  CONTAINER_LABELS,
  containerKindFromLook,
  createEmptyScene,
  openingKeyOf,
  TWIN_MAX_ZONES,
  type BarrelMeta,
  type CaseMeta,
  type ContainerKind,
  type OpeningGeometry,
  type RoomWall,
  type SlotPlacementSummary,
  type TwinSceneDocument,
  type TwinSettings,
} from "./scene-types";
import { TwinControls } from "./twin-controls";
import { TwinInspector } from "./twin-inspector";
import { TwinStage } from "./twin-stage";

const RECTIFY_MAX = 480;

export type CellarTwinViewProps = {
  accountId: string;
  tenantId: string;
  opened: Pick<StorageRead<"unit">, "unit" | "bottles">;
  photo: UnitPhoto;
  lit: Opening | null;
  stale: boolean;
  old: boolean;
  onPressOpening: (at: Opening) => void;
  onFallbackToPhoto: () => void;
};

/**
 * Live Real-Photo 3D Cellar Cutout Twin connected to a `StorageUnit` and its bottles.
 * Gates editing & snapshot confirmation on device load + live fresh reads, preserves imported
 * calibration corners, and only links canonical unit slots to `OpeningSheet`.
 */
export function CellarTwinView({
  accountId,
  tenantId,
  opened,
  photo,
  lit,
  stale,
  old,
  onPressOpening,
  onFallbackToPhoto,
}: CellarTwinViewProps) {
  const { unit, bottles } = opened;
  const unitCorners = photo.corners ?? START;
  const rowFp = useMemo(() => rowLayoutFingerprint(unit.rows), [unit.rows]);
  const binding = useMemo(
    () => ({ accountId, tenantId, unitId: unit.unitId, mediaId: photo.mediaId }),
    [accountId, tenantId, unit.unitId, photo.mediaId],
  );

  const [scene, setScene] = useState<TwinSceneDocument>(() => createEmptyScene(unitCorners, unit.look, rowFp));
  const [sceneLoaded, setSceneLoaded] = useState(false);
  const [decoded, setDecoded] = useState<DecodedCellarPhoto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [roomOpen, setRoomOpen] = useState(false);

  // Load persisted device scene; preserve imported calibration corners unless photo changed.
  useEffect(() => {
    ensureTwinSessionCleanup();
    let active = true;
    void loadTwinScene(binding).then((saved) => {
      if (!active) return;
      if (saved) {
        const snapshotValid = saved.rowFingerprint === rowFp;
        setScene({
          ...saved,
          corners: saved.cornersFromImport ? saved.corners : unitCorners,
          rowFingerprint: rowFp,
          photoSnapshot: snapshotValid ? saved.photoSnapshot : null,
        });
      } else {
        setScene(createEmptyScene(unitCorners, unit.look, rowFp));
      }
      setSceneLoaded(true);
    });
    return () => { active = false; };
  }, [binding, unitCorners, unit.look, rowFp]);

  useEffect(() => {
    let cancelled = false;
    let current: DecodedCellarPhoto | null = null;
    void decodeSameOriginPhoto(photoSource(photo.mediaId))
      .then((res) => {
        if (cancelled) { res.dispose(); return; }
        current = res;
        setLoadError(null);
        setDecoded(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load photo.");
      });
    return () => {
      cancelled = true;
      current?.dispose();
    };
  }, [photo.mediaId]);

  const persist = useCallback((next: TwinSceneDocument, onSavedNote?: string) => {
    setScene(next);
    void saveTwinScene(binding, next).then((outcome) => {
      if (!outcome.ok) setStatusNote(outcome.error);
      else if (onSavedNote) setStatusNote(outcome.durable ? onSavedNote : `${onSavedNote} (kept in memory for this session only.)`);
    });
  }, [binding]);

  const activeKind = scene.settings.kindOverride ?? containerKindFromLook(unit.look);
  const openings = useMemo(
    () => buildOpeningGeometries(unit.rows, unit.look, {
      kindOverride: scene.settings.kindOverride,
      zones: scene.zones,
      customPolygons: scene.customPolygons,
    }),
    [unit.rows, unit.look, scene.settings.kindOverride, scene.zones, scene.customPolygons],
  );

  const liveEntries = useMemo(
    () => bottles.map((b) => ({ key: openingKeyOf(b.row, b.column), bottleId: b.bottle.bottleId, place: b.place })),
    [bottles],
  );
  const confirmedEmptyKeys = useMemo(() => confirmedEmptyKeysFromSnapshot(scene.photoSnapshot), [scene.photoSnapshot]);
  const diffs = useMemo(() => reconcilePhotoWithLedger(openings, liveEntries, scene.photoSnapshot), [openings, liveEntries, scene.photoSnapshot]);

  const rectified = useMemo(() => {
    if (!decoded?.analysisBuffer) return null;
    const aspect = decoded.width / Math.max(decoded.height, 1);
    const outW = aspect >= 1 ? RECTIFY_MAX : Math.max(120, Math.round(RECTIFY_MAX * aspect));
    const outH = aspect >= 1 ? Math.max(120, Math.round(RECTIFY_MAX / aspect)) : RECTIFY_MAX;
    return rectifyPhotoBuffer(decoded.analysisBuffer, scene.corners, outW, outH);
  }, [decoded, scene.corners]);

  const cutout = useMemo(() => {
    if (!rectified) return null;
    return buildCutoutAnalysis(rectified, openings, scene.settings.cutoutSensitivity, scene.settings.frameFeather, confirmedEmptyKeys);
  }, [rectified, openings, scene.settings.cutoutSensitivity, scene.settings.frameFeather, confirmedEmptyKeys]);

  const litKey = lit ? openingKeyOf(lit.row, lit.column) : null;
  const selectedOpening: OpeningGeometry | null = useMemo(
    () => openings.find((o) => o.key === selectedKey) ?? null,
    [openings, selectedKey],
  );

  const selectedBottles: SlotPlacementSummary[] = useMemo(() => {
    if (!selectedOpening?.linkedAddress) return [];
    const { row, column } = selectedOpening.linkedAddress;
    return bottles
      .filter((b) => b.row === row && b.column === column)
      .map((b) => ({
        address: { row: b.row, column: b.column, place: b.place },
        bottleId: b.bottle.bottleId,
        producerName: b.bottle.producerName,
        wineName: b.bottle.wineName,
        vintageLabel: b.bottle.vintageKind === "non_vintage" ? "NV" : b.bottle.vintageYear ? String(b.bottle.vintageYear) : "Year unknown",
        volumeMl: b.bottle.volumeMl,
      }));
  }, [bottles, selectedOpening]);

  function handleChangeSettings(patch: Partial<TwinSettings>) {
    persist({ ...scene, settings: { ...scene.settings, ...patch } });
  }

  function handleChangeKind(kind: ContainerKind) {
    persist(
      { ...scene, customPolygons: [], cornersFromImport: false, corners: unitCorners, settings: { ...scene.settings, kindOverride: kind } },
      `Switched 3D cutout style to ${CONTAINER_LABELS[kind]}.`,
    );
  }

  function handleAutoDetect() {
    if (!rectified) { setStatusNote("Wait for the photo to finish loading before auto-detecting cutouts."); return; }
    const proposal = detectStructureFromRectified(rectified);
    if (proposal.abstained) { setStatusNote(`Auto-detect abstained: ${proposal.reason}`); return; }
    persist(
      { ...scene, settings: { ...scene.settings, kindOverride: proposal.suggestedKind } },
      `${proposal.reason} Applied visual style only (your confirmed unit rows stay unchanged).`,
    );
  }

  function handleConfirmSnapshot() {
    if (stale || old || !decoded) return;
    const snap = snapshotFromBottles(openings, liveEntries);
    persist(
      { ...scene, rowFingerprint: rowFp, photoSnapshot: snap },
      `Confirmed photo matches ${liveEntries.length} bottle placement(s).`,
    );
  }

  function handleImportFitJson(raw: string) {
    const parsed = parseFitJson(raw, decoded ? { width: decoded.width, height: decoded.height } : undefined);
    if (!parsed.ok) { setStatusNote(parsed.error); return; }
    const f = parsed.value;
    persist(
      {
        ...scene,
        corners: f.corners,
        cornersFromImport: true,
        customPolygons: f.polygons,
        zones: [],
        photoSnapshot: null,
        settings: { ...scene.settings, kindOverride: f.containerKind, eyeDistance: f.eyeDistance, eyeOffset: f.eyeOffset },
      },
      `Imported ${f.polygons.length} openings (${f.rackType}, scale: ${f.scaleSource}).${f.mixedCapacityRows.length > 0 ? ` Mixed-capacity rows: ${f.mixedCapacityRows.join(", ")}.` : ""}`,
    );
  }

  function handleExportScene() {
    const blob = new Blob([JSON.stringify(exportSanitizedScene(scene), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "terroir-3d-scene.json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote("Exported sanitized 3D scene geometry (no photo, names, or bottle IDs).");
  }

  function handleImportScene(raw: string) {
    const res = importSanitizedScene(raw, scene);
    if (!res.ok) { setStatusNote(res.error); return; }
    persist(res.scene, "Imported sanitized 3D scene geometry onto this unit.");
  }

  function handleAddZone(kind: ContainerKind) {
    if (scene.zones.length >= TWIN_MAX_ZONES) return;
    const idx = scene.zones.length;
    const nextZone = {
      zoneId: `zone-${Date.now()}-${idx}`,
      label: `Zone ${idx + 1}`,
      kind,
      bounds: nextNonOverlappingZoneBounds(idx),
      rows: kind === "barrel" ? 2 : 3,
      columns: kind === "barrel" ? 2 : 4,
      depthLayers: kind === "rack" ? 2 : 1,
      pile: kind === "diamond",
      holds: kind === "diamond" ? 12 : kind === "case" ? 12 : 1,
    };
    persist({ ...scene, customPolygons: [], photoSnapshot: null, zones: [...scene.zones, nextZone] }, `Added ${CONTAINER_LABELS[kind]} zone.`);
  }

  function handleForget() {
    void forgetTwinScene(binding).then((ok) => {
      setScene(createEmptyScene(unitCorners, unit.look, rowFp));
      setSelectedKey(null);
      setStatusNote(ok ? "Cleared device-local 3D cutout metadata for this unit." : "Cleared session state, but device storage could not be purged.");
    });
  }

  if (loadError) {
    return (
      <div className="grid gap-sm rounded-card bg-surface-sunken p-md">
        <p role="alert" className="text-control text-ink-soft">{loadError}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-md">
      <TwinStage
        photoSource={decoded?.texSource ?? null}
        photoWidth={decoded?.width ?? photo.width}
        photoHeight={decoded?.height ?? photo.height}
        corners={scene.corners}
        recessDepth={scene.settings.recessDepth}
        eyeDistance={scene.settings.eyeDistance}
        eyeOffset={scene.settings.eyeOffset}
        cutout={cutout}
        openings={openings}
        diffs={diffs}
        hasConfirmedSnapshot={scene.photoSnapshot !== null}
        cases={scene.cases}
        walls={scene.walls}
        selectedKey={selectedKey}
        litKey={litKey}
        modeLabel={scene.zones.length > 0 ? `Multi-zone (${scene.zones.length})` : CONTAINER_LABELS[activeKind]}
        onSelectOpening={(hit) => setSelectedKey(hit.key)}
        onUnavailable={onFallbackToPhoto}
      />

      {selectedOpening ? (
        <TwinInspector
          key={selectedOpening.key}
          opening={selectedOpening}
          bottles={selectedBottles}
          diff={diffs.get(selectedOpening.key)}
          tenantId={tenantId}
          barrel={scene.barrels[selectedOpening.key]}
          caseMeta={scene.cases[selectedOpening.key]}
          onUpdateBarrel={(key: string, next: BarrelMeta) => persist({ ...scene, barrels: { ...scene.barrels, [key]: next } }, `Saved cask details for ${next.lotName}.`)}
          onUpdateCase={(key: string, next: CaseMeta) => persist({ ...scene, cases: { ...scene.cases, [key]: next } })}
          onOpenSlotSheet={(row, column) => onPressOpening({ row, column })}
          onClearSelection={() => setSelectedKey(null)}
        />
      ) : null}

      {roomOpen ? (
        <RoomComposer walls={scene.walls} onChangeWalls={(walls: RoomWall[]) => persist({ ...scene, walls })} />
      ) : null}

      <TwinControls
        activeKind={activeKind}
        settings={scene.settings}
        zones={scene.zones}
        hasSnapshot={scene.photoSnapshot !== null}
        canConfirmSnapshot={sceneLoaded && decoded !== null && !stale && !old && scene.zones.length === 0 && scene.customPolygons.length === 0}
        disabled={!sceneLoaded}
        statusNote={statusNote}
        roomOpen={roomOpen}
        onChangeKind={handleChangeKind}
        onChangeSettings={handleChangeSettings}
        onAutoDetect={handleAutoDetect}
        onConfirmSnapshot={handleConfirmSnapshot}
        onImportFitJson={handleImportFitJson}
        onImportSceneJson={handleImportScene}
        onExportSceneJson={handleExportScene}
        onAddZone={handleAddZone}
        onClearZones={() => persist({ ...scene, zones: [] }, "Cleared cutout zones.")}
        onToggleRoom={() => setRoomOpen((v) => !v)}
        onForgetDevice={handleForget}
      />
    </div>
  );
}
