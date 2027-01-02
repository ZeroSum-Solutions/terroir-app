"use client";

import { Check, Download, Layers, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  CONTAINER_KINDS,
  CONTAINER_LABELS,
  TWIN_MAX_ZONES,
  type ContainerKind,
  type TwinSettings,
  type TwinZone,
} from "./scene-types";
import styles from "./twin.module.css";

export type TwinControlsProps = {
  activeKind: ContainerKind;
  settings: TwinSettings;
  zones: readonly TwinZone[];
  hasSnapshot: boolean;
  canConfirmSnapshot: boolean;
  disabled?: boolean;
  statusNote: string | null;
  roomOpen: boolean;
  onChangeKind: (kind: ContainerKind) => void;
  onChangeSettings: (patch: Partial<TwinSettings>) => void;
  onAutoDetect: () => void;
  onConfirmSnapshot: () => void;
  onImportFitJson: (raw: string) => void;
  onImportSceneJson: (raw: string) => void;
  onExportSceneJson: () => void;
  onAddZone: (kind: ContainerKind) => void;
  onClearZones: () => void;
  onToggleRoom: () => void;
  onForgetDevice: () => void;
};

/**
 * Red Field control bar for the Real-Photo 3D Cellar Cutout Twin:
 * container style switcher, 44px sliders, auto-detect, `fit.json` import,
 * multi-zone cutouts (capped at 12), confirmed photo sync, and two-tap Forget.
 */
export function TwinControls({
  activeKind,
  settings,
  zones,
  hasSnapshot,
  canConfirmSnapshot,
  disabled = false,
  statusNote,
  roomOpen,
  onChangeKind,
  onChangeSettings,
  onAutoDetect,
  onConfirmSnapshot,
  onImportFitJson,
  onImportSceneJson,
  onExportSceneJson,
  onAddZone,
  onClearZones,
  onToggleRoom,
  onForgetDevice,
}: TwinControlsProps) {
  const fitInputRef = useRef<HTMLInputElement>(null);
  const sceneInputRef = useRef<HTMLInputElement>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const id = useId();
  const zonesFull = zones.length >= TWIN_MAX_ZONES;

  async function readJsonFile(event: ChangeEvent<HTMLInputElement>, deliver: (text: string) => void) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    deliver(await file.text());
  }

  return (
    <fieldset disabled={disabled} className="grid gap-md">
      <div className="grid gap-xs">
        <p className="text-caption text-grey">
          Cellar object style{zones.length > 0 ? " (clear zones to switch whole-wall style)" : ""}
        </p>
        <div className={styles.modeBar} role="group" aria-label="Cellar object style">
          {CONTAINER_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              disabled={disabled || zones.length > 0}
              className={styles.chip}
              aria-pressed={zones.length === 0 && activeKind === kind}
              onClick={() => onChangeKind(kind)}
            >
              {CONTAINER_LABELS[kind]}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.sliderGrid}>
        <div className={styles.sliderField}>
          <label htmlFor={`${id}-depth`} className={styles.sliderRow}>
            <span>3D recess depth</span>
            <strong>{Math.round(settings.recessDepth * 100)}%</strong>
          </label>
          <input
            id={`${id}-depth`}
            type="range"
            min={0.05}
            max={0.34}
            step={0.01}
            value={settings.recessDepth}
            className={styles.range}
            onChange={(e) => onChangeSettings({ recessDepth: Number(e.target.value) })}
          />
        </div>

        <div className={styles.sliderField}>
          <label htmlFor={`${id}-mask`} className={styles.sliderRow}>
            <span>Frame cutout mask</span>
            <strong>{Math.round(settings.cutoutSensitivity * 100)}%</strong>
          </label>
          <input
            id={`${id}-mask`}
            type="range"
            min={0}
            max={1}
            step={0.04}
            value={settings.cutoutSensitivity}
            className={styles.range}
            onChange={(e) => onChangeSettings({ cutoutSensitivity: Number(e.target.value) })}
          />
        </div>

        <div className={styles.sliderField}>
          <label htmlFor={`${id}-feather`} className={styles.sliderRow}>
            <span>Cutout edge feather</span>
            <strong>{settings.frameFeather} px</strong>
          </label>
          <input
            id={`${id}-feather`}
            type="range"
            min={0}
            max={4}
            step={1}
            value={settings.frameFeather}
            className={styles.range}
            onChange={(e) => onChangeSettings({ frameFeather: Number(e.target.value) })}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-xs">
        <PressButton size="sm" onClick={onAutoDetect}>
          <Sparkles size={15} aria-hidden="true" />
          <span>Auto-detect cutouts</span>
        </PressButton>

        <PressButton size="sm" disabled={!canConfirmSnapshot} onClick={onConfirmSnapshot}>
          <Check size={15} aria-hidden="true" />
          <span>{hasSnapshot ? "Re-confirm photo matches cellar" : "Confirm photo matches cellar"}</span>
        </PressButton>

        <PressButton size="sm" onClick={onToggleRoom}>
          <Layers size={15} aria-hidden="true" />
          <span>{roomOpen ? "Hide 3D room walls" : "3D room walls"}</span>
        </PressButton>

        <PressButton size="sm" onClick={() => fitInputRef.current?.click()}>
          <Upload size={15} aria-hidden="true" />
          <span>Import fit.json</span>
        </PressButton>

        <PressButton size="sm" onClick={onExportSceneJson}>
          <Download size={15} aria-hidden="true" />
          <span>Export scene</span>
        </PressButton>

        <PressButton size="sm" onClick={() => sceneInputRef.current?.click()}>
          <Upload size={15} aria-hidden="true" />
          <span>Import scene</span>
        </PressButton>

        {confirmForget ? (
          <>
            <PressButton size="sm" tone="secondary" onClick={() => { setConfirmForget(false); onForgetDevice(); }}>
              Confirm clear on this device
            </PressButton>
            <PressButton size="sm" onClick={() => setConfirmForget(false)}>Cancel</PressButton>
          </>
        ) : (
          <PressButton size="sm" onClick={() => setConfirmForget(true)}>
            <Trash2 size={15} aria-hidden="true" />
            <span>Forget on this device</span>
          </PressButton>
        )}

        <input
          ref={fitInputRef}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          aria-label="Import cellar-from-photo fit JSON"
          onChange={(e) => void readJsonFile(e, onImportFitJson)}
        />
        <input
          ref={sceneInputRef}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          aria-label="Import sanitized 3D scene JSON"
          onChange={(e) => void readJsonFile(e, onImportSceneJson)}
        />
      </div>

      <div className="flex flex-wrap items-center gap-xs">
        <span className="text-body-sm text-ink-soft">Multi-zone photo cutouts ({zones.length}/{TWIN_MAX_ZONES}):</span>
        <PressButton size="sm" disabled={zonesFull} onClick={() => onAddZone("rack")}><Plus size={14} aria-hidden="true" /><span>Shelf zone</span></PressButton>
        <PressButton size="sm" disabled={zonesFull} onClick={() => onAddZone("diamond")}><Plus size={14} aria-hidden="true" /><span>Diamond zone</span></PressButton>
        <PressButton size="sm" disabled={zonesFull} onClick={() => onAddZone("case")}><Plus size={14} aria-hidden="true" /><span>Case stack</span></PressButton>
        <PressButton size="sm" disabled={zonesFull} onClick={() => onAddZone("barrel")}><Plus size={14} aria-hidden="true" /><span>Barrel bay</span></PressButton>
        {zones.length > 0 ? (
          <PressButton size="sm" onClick={onClearZones}>Reset zones ({zones.length})</PressButton>
        ) : null}
      </div>

      {statusNote ? (
        <p role="status" className="text-body-sm font-medium text-ink-soft">{statusNote}</p>
      ) : null}
    </fieldset>
  );
}
