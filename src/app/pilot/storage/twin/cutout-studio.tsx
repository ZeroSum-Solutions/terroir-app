"use client";

import { Box, Search, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Row } from "@/domains/pilot/storage/port";
import { CARD, INPUT } from "../../setup/setup-api";
import { START } from "../photo-fit";
import { buildCutoutAnalysis, detectStructureFromRectified, rectifyPhotoBuffer } from "./cutout-analyzer";
import { parseFitJson } from "./fit-import";
import { buildOpeningGeometries, nextNonOverlappingZoneBounds } from "./openings";
import { decodeLocalPhotoFile, type DecodedCellarPhoto } from "./photo-decode";
import { RoomComposer } from "./room-composer";
import { confirmedEmptyKeysFromSnapshot, reconcilePhotoWithLedger, snapshotFromBottles } from "./scene-diff";
import { exportSanitizedScene, importSanitizedScene } from "./scene-store";
import {
  CONTAINER_LABELS,
  createEmptyScene,
  openingKeyOf,
  TWIN_MAX_ZONES,
  type BarrelMeta,
  type CaseMeta,
  type ContainerKind,
  type RoomWall,
  type SlotPlacementSummary,
  type TwinSceneDocument,
  type TwinSettings,
} from "./scene-types";
import { TwinControls } from "./twin-controls";
import { TwinInspector } from "./twin-inspector";
import { TwinStage } from "./twin-stage";

const RECTIFY_MAX = 480;

type StudioBottle = SlotPlacementSummary & { key: string };

const SAMPLE_COLLECTOR_WINES: readonly Omit<StudioBottle, "address" | "key" | "bottleId">[] = [
  { producerName: "Domaine Valmont", wineName: "Clos des Pierres", vintageLabel: "2015", volumeMl: 750 },
  { producerName: "Château Haut-Verge", wineName: "Grand Vin", vintageLabel: "2010", volumeMl: 1500 },
  { producerName: "Tenuta Corvo", wineName: "Bricco Alto Barolo", vintageLabel: "2016", volumeMl: 750 },
  { producerName: "Maison Lumière", wineName: "Blanc de Blancs", vintageLabel: "2008", volumeMl: 1500 },
  { producerName: "Bodega Altiplano", wineName: "Reserva Parcela 4", vintageLabel: "2012", volumeMl: 750 },
  { producerName: "Weingut Steilhang", wineName: "Schiefer GG", vintageLabel: "2019", volumeMl: 750 },
];

const DEFAULT_STUDIO_ROWS: Row[] = Array.from({ length: 4 }, () => ({
  columns: 6,
  holds: 2,
  pile: false,
  missing: [],
  height: 10,
}));

function seedStudioBottles(rows: readonly Row[]): StudioBottle[] {
  const initialOpenings = buildOpeningGeometries(rows, "rack", { kindOverride: "rack" });
  return initialOpenings.slice(0, Math.min(8, initialOpenings.length)).map((opening, idx) => {
    const sample = SAMPLE_COLLECTOR_WINES[idx % SAMPLE_COLLECTOR_WINES.length];
    return {
      ...sample,
      bottleId: `studio-bottle-${idx + 1}`,
      key: opening.key,
      address: { row: opening.row, column: opening.column, place: opening.pile ? null : 1 },
    };
  });
}

export type CutoutStudioProps = {
  onClose: () => void;
};

/**
 * Real-Photo 3D Cellar Cutout Studio — standalone local sandbox inside `/pilot/storage`.
 * Drop any real cellar photo from your device (`createImageBitmap` -> WebGL2, 100% CSP-safe,
 * zero uploads, zero live-stock writes), optionally import `fit.json`, auto-detect structure,
 * and explore bottles, shelves, diamonds, openable cases, barrels, and multi-wall rooms.
 */
export function CutoutStudio({ onClose }: CutoutStudioProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const loadGenRef = useRef(0);
  const activeBitmapRef = useRef<DecodedCellarPhoto | null>(null);

  const [decoded, setDecoded] = useState<DecodedCellarPhoto | null>(null);
  const [hasPhoto, setHasPhoto] = useState(false);
  const [rows, setRows] = useState<Row[]>(DEFAULT_STUDIO_ROWS);
  const [scene, setScene] = useState<TwinSceneDocument>(() => createEmptyScene(START, "rack"));
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [studioBottles, setStudioBottles] = useState<StudioBottle[]>(() => seedStudioBottles(DEFAULT_STUDIO_ROWS));
  const [statusNote, setStatusNote] = useState<string | null>(
    "Choose any real photograph of your cellar to extract 3D photo cutouts locally on this device. Sample wines shown below do not affect live stock.",
  );
  const [roomOpen, setRoomOpen] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    titleRef.current?.focus();
    return () => {
      loadGenRef.current += 1;
      activeBitmapRef.current?.dispose();
      activeBitmapRef.current = null;
    };
  }, []);

  const activeKind: ContainerKind = scene.settings.kindOverride ?? "rack";
  const openings = useMemo(
    () => buildOpeningGeometries(rows, activeKind === "barrel" ? "other" : activeKind, {
      kindOverride: activeKind,
      zones: scene.zones,
      customPolygons: scene.customPolygons,
    }),
    [rows, activeKind, scene.zones, scene.customPolygons],
  );

  const liveEntries = useMemo(() => studioBottles.map(({ key, bottleId, address }) => ({ key, bottleId, place: address.place })), [studioBottles]);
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

  const litKey = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return null;
    const hit = studioBottles.find((b) => `${b.producerName} ${b.wineName} ${b.vintageLabel} ${b.volumeMl}`.toLowerCase().includes(q));
    return hit?.key ?? null;
  }, [searchText, studioBottles]);

  const selectedOpening = useMemo(() => openings.find((o) => o.key === selectedKey) ?? null, [openings, selectedKey]);
  const selectedBottles = useMemo(() => studioBottles.filter((b) => b.key === selectedKey), [studioBottles, selectedKey]);

  async function onPickPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const gen = ++loadGenRef.current;
    try {
      const next = await decodeLocalPhotoFile(file);
      if (gen !== loadGenRef.current) {
        next.dispose();
        return;
      }
      activeBitmapRef.current?.dispose();
      activeBitmapRef.current = next;
      setDecoded(next);
      setHasPhoto(true);
      setSelectedKey(null);
      setScene(createEmptyScene(START, "rack"));
      setWebglUnavailable(false);
      setStatusNote(`Loaded real photo (${next.width}×${next.height}px) directly into WebGL2. Nothing was uploaded.`);
    } catch (err: unknown) {
      if (gen === loadGenRef.current) {
        setStatusNote(err instanceof Error ? err.message : "Could not decode this photo.");
      }
    }
  }

  function handleAutoDetect() {
    if (!rectified) { setStatusNote("Choose a cellar photo first."); return; }
    const proposal = detectStructureFromRectified(rectified);
    if (proposal.abstained) { setStatusNote(`Auto-detect abstained: ${proposal.reason}`); return; }
    setRows(Array.from({ length: proposal.rows }, () => ({
      columns: proposal.columns,
      holds: proposal.suggestedKind === "diamond" ? 12 : 2,
      pile: proposal.suggestedKind === "diamond",
      missing: [],
      height: 10,
    })));
    setScene((prev) => ({ ...prev, customPolygons: [], zones: [], photoSnapshot: null, settings: { ...prev.settings, kindOverride: proposal.suggestedKind } }));
    setStatusNote(`${proposal.reason} Confidence ${Math.round(proposal.confidence * 100)}%.`);
  }

  function handleImportFitJson(raw: string) {
    const parsed = parseFitJson(raw, decoded ? { width: decoded.width, height: decoded.height } : undefined);
    if (!parsed.ok) { setStatusNote(parsed.error); return; }
    const f = parsed.value;
    setScene((prev) => ({
      ...prev,
      corners: f.corners,
      cornersFromImport: true,
      customPolygons: f.polygons,
      zones: [],
      photoSnapshot: null,
      settings: { ...prev.settings, kindOverride: f.containerKind, eyeDistance: f.eyeDistance, eyeOffset: f.eyeOffset },
    }));
    setStatusNote(`Imported ${f.polygons.length} bins from fit.json (${f.rackType}).`);
  }

  function handleAddZone(kind: ContainerKind) {
    if (scene.zones.length >= TWIN_MAX_ZONES) return;
    const idx = scene.zones.length;
    const zone = {
      zoneId: `studio-zone-${Date.now()}-${idx}`,
      label: `Zone ${idx + 1}`,
      kind,
      bounds: nextNonOverlappingZoneBounds(idx),
      rows: kind === "barrel" ? 2 : 3,
      columns: kind === "barrel" ? 2 : 4,
      depthLayers: kind === "rack" ? 2 : 1,
      pile: kind === "diamond",
      holds: kind === "diamond" ? 12 : kind === "case" ? 12 : 1,
    };
    setScene((prev) => ({ ...prev, customPolygons: [], photoSnapshot: null, zones: [...prev.zones, zone] }));
    setStatusNote(`Added ${CONTAINER_LABELS[kind]} zone on this photo.`);
  }

  function handleToggleSampleBottle(row: number, column: number) {
    const key = openingKeyOf(row, column);
    const exists = studioBottles.some((b) => b.key === key);
    if (exists) {
      setStudioBottles((prev) => prev.filter((b) => b.key !== key));
      setStatusNote(
        scene.photoSnapshot
          ? `Removed sample bottle from R${row}·C${column} — cavity patched with no ghost bottle.`
          : `Removed sample bottle from R${row}·C${column}. Confirm photo matches cellar first to preview empty-cavity patching.`,
      );
    } else {
      const sample = SAMPLE_COLLECTOR_WINES[(row + column) % SAMPLE_COLLECTOR_WINES.length];
      setStudioBottles((prev) => [...prev, { ...sample, bottleId: `studio-${Date.now()}`, key, address: { row, column, place: 1 } }]);
      setStatusNote(`Placed sample bottle (${sample.producerName} ${sample.vintageLabel}) into R${row}·C${column}.`);
    }
  }

  function handleResetAll() {
    loadGenRef.current += 1;
    activeBitmapRef.current?.dispose();
    activeBitmapRef.current = null;
    setDecoded(null);
    setHasPhoto(false);
    setScene(createEmptyScene(START, "rack"));
    setRows(DEFAULT_STUDIO_ROWS);
    setStudioBottles(seedStudioBottles(DEFAULT_STUDIO_ROWS));
    setSelectedKey(null);
    setSearchText("");
    setStatusNote("Cleared studio photo, cutouts, and sample placements.");
  }

  return (
    <section className={`${CARD} grid gap-lg`} aria-labelledby="studio-3d-title">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="grid gap-2xs">
          <h2 ref={titleRef} tabIndex={-1} id="studio-3d-title" className="flex items-center gap-xs font-serif text-subheading outline-none">
            <Box size={20} aria-hidden="true" />
            <span>Real-photo 3D cellar cutout studio</span>
          </h2>
          <p className="text-body-sm text-ink-soft">
            Turn any real cellar photo into an interactive 3D digital twin — bottle for bottle, shelf by shelf, barrel by barrel, case by case. Local sandbox only; sample wines never touch your live inventory.
          </p>
        </div>
        <PressButton size="sm" onClick={onClose}>
          <X size={15} aria-hidden="true" />
          <span>Close studio</span>
        </PressButton>
      </div>

      <div className="flex flex-wrap items-center gap-sm">
        <PressButton tone="primary" onClick={() => fileRef.current?.click()}>
          <Upload size={16} aria-hidden="true" />
          <span>{hasPhoto ? "Replace cellar photo" : "Choose real cellar photo"}</span>
        </PressButton>
        <input ref={fileRef} type="file" accept="image/*" className="sr-only" aria-label="Choose real cellar photo" onChange={(e) => void onPickPhoto(e)} />
        <label className="flex min-w-0 flex-1 basis-56 items-center gap-xs">
          <Search size={16} className="shrink-0 text-ink-soft" aria-hidden="true" />
          <input
            type="search"
            className={INPUT}
            placeholder="Light a sample bottle in 3D (e.g. Barolo, 2008)…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </label>
      </div>

      {webglUnavailable ? (
        <p role="alert" className="rounded-md bg-risk-wash p-sm text-control text-risk-ink">
          WebGL2 is unavailable in this browser. Open a saved storage unit to use the 2D fitted photo and slot grid.
        </p>
      ) : (
        <TwinStage
          photoSource={decoded?.texSource ?? null}
          photoWidth={decoded?.width ?? 1600}
          photoHeight={decoded?.height ?? 1200}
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
          onUnavailable={() => setWebglUnavailable(true)}
        />
      )}

      {selectedOpening ? (
        <TwinInspector
          key={selectedOpening.key}
          opening={selectedOpening}
          bottles={selectedBottles}
          diff={diffs.get(selectedOpening.key)}
          tenantId={null}
          isStudioSample={true}
          barrel={scene.barrels[selectedOpening.key]}
          caseMeta={scene.cases[selectedOpening.key]}
          onUpdateBarrel={(key: string, next: BarrelMeta) => setScene((p) => ({ ...p, barrels: { ...p.barrels, [key]: next } }))}
          onUpdateCase={(key: string, next: CaseMeta) => setScene((p) => ({ ...p, cases: { ...p.cases, [key]: next } }))}
          onOpenSlotSheet={handleToggleSampleBottle}
          onClearSelection={() => setSelectedKey(null)}
        />
      ) : null}

      {roomOpen ? (
        <RoomComposer walls={scene.walls} onChangeWalls={(walls: RoomWall[]) => setScene((p) => ({ ...p, walls }))} />
      ) : null}

      <TwinControls
        activeKind={activeKind}
        settings={scene.settings}
        zones={scene.zones}
        hasSnapshot={scene.photoSnapshot !== null}
        canConfirmSnapshot={hasPhoto && openings.length > 0}
        statusNote={statusNote}
        roomOpen={roomOpen}
        onChangeKind={(kind) => setScene((p) => ({ ...p, customPolygons: [], cornersFromImport: false, settings: { ...p.settings, kindOverride: kind } }))}
        onChangeSettings={(patch: Partial<TwinSettings>) => setScene((p) => ({ ...p, settings: { ...p.settings, ...patch } }))}
        onAutoDetect={handleAutoDetect}
        onConfirmSnapshot={() => {
          setScene((p) => ({ ...p, photoSnapshot: snapshotFromBottles(openings, liveEntries) }));
          setStatusNote(`Confirmed photo matches ${liveEntries.length} sample bottle(s). Remove one to preview empty-cavity patching.`);
        }}
        onImportFitJson={handleImportFitJson}
        onImportSceneJson={(raw) => {
          const res = importSanitizedScene(raw, scene);
          if (!res.ok) { setStatusNote(res.error); return; }
          if (res.studioRows) setRows(res.studioRows);
          setScene(res.scene);
          setSelectedKey(null);
          setStatusNote("Imported sanitized 3D scene geometry.");
        }}
        onExportSceneJson={() => {
          const blob = new Blob([JSON.stringify(exportSanitizedScene(scene, rows), null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "terroir-3d-studio-scene.json";
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          setStatusNote("Exported sanitized 3D scene JSON (no filename, photo, or bottle IDs).");
        }}
        onAddZone={handleAddZone}
        onClearZones={() => setScene((p) => ({ ...p, zones: [] }))}
        onToggleRoom={() => setRoomOpen((v) => !v)}
        onForgetDevice={handleResetAll}
      />
    </section>
  );
}
