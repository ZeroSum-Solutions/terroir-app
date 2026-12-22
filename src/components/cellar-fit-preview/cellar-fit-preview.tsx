"use client";

import { useState } from "react";
import { StatusChip, type WaxTone } from "@/components/status-chip";
import { PressButton } from "@/components/terroir-ui/press-button";
import {
  FIT_PREVIEW_PRESETS,
  SYNTHETIC_KNOWN_DIAMOND_RACK,
  cellarFitPreviewSchema,
  parseCellarFitPreviewJson,
  type CellarFitPreviewModel,
  type FitPreviewPresetKey,
  type RackFamily,
  type RackStatus,
  type ScaleSource,
} from "@/domains/cellar-fit-preview";
import { cn } from "@/lib/utils";
import { CandidateBinMap } from "./candidate-bin-map";

type SourceMode = FitPreviewPresetKey | "custom";

const STATUS_META: Record<RackStatus, { label: string; tone: WaxTone }> = {
  known: { label: "Rack known", tone: "optimal" },
  ambiguous: { label: "Rack ambiguous", tone: "attention" },
  unknown: { label: "Rack unknown", tone: "urgent" },
};

const SCALE_META: Record<ScaleSource, { label: string; tone: WaxTone }> = {
  lidar: { label: "Scale: LiDAR", tone: "optimal" },
  known_reference: { label: "Scale: Known reference", tone: "optimal" },
  assumed: { label: "Scale: Assumed prior", tone: "attention" },
  unknown: { label: "Scale: Unknown", tone: "muted" },
};

const FAMILY_LABELS: Record<RackFamily, string> = {
  diamond_lattice_wall: "Diamond lattice",
  diamond_lattice: "Diamond lattice",
  square_cubby: "Square cubby",
  single_slot_grid: "Single-slot grid",
  unknown: "Unknown rack family",
};

const PRESET_MODELS: Record<FitPreviewPresetKey, CellarFitPreviewModel> = {
  synthetic_diamond: cellarFitPreviewSchema.parse(FIT_PREVIEW_PRESETS.synthetic_diamond.payload),
  ios_unknown: cellarFitPreviewSchema.parse(FIT_PREVIEW_PRESETS.ios_unknown.payload),
};

const TAB_BASE =
  "min-h-11 rounded-pill border px-3.5 text-center text-body-sm font-medium tracking-tight transition-[background,background-color,color,box-shadow,border-color] duration-150 focus-ring-inset";
const TAB_ACTIVE =
  "border-white/15 [background:var(--t-merlot-gradient)] text-white [box-shadow:var(--t-shadow-merlot)]";
const TAB_IDLE = "border-transparent bg-transparent text-ink-soft hover:bg-surface/80 hover:text-ink";

export interface CellarFitPreviewProps {
  readonly initialMode?: SourceMode;
  readonly className?: string;
}

export function CellarFitPreview({ initialMode = "synthetic_diamond", className }: CellarFitPreviewProps) {
  const [mode, setMode] = useState<SourceMode>(initialMode);
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(SYNTHETIC_KNOWN_DIAMOND_RACK, null, 2));
  const [customModel, setCustomModel] = useState<CellarFitPreviewModel | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedBinId, setSelectedBinId] = useState<string | null>(null);

  const activeModel = mode === "custom" ? customModel : PRESET_MODELS[mode];

  function selectPreset(preset: FitPreviewPresetKey) {
    setMode(preset);
    setParseError(null);
    setSelectedBinId(PRESET_MODELS[preset].candidateBins[0]?.previewId ?? null);
  }

  function handleLoadCustomJson() {
    const result = parseCellarFitPreviewJson(jsonDraft);
    if (!result.ok) {
      setCustomModel(null);
      setParseError(result.error);
      setSelectedBinId(null);
      return;
    }
    setParseError(null);
    setCustomModel(result.data);
    setSelectedBinId(result.data.candidateBins[0]?.previewId ?? null);
  }

  return (
    <article
      aria-label="Cellar from photo fit preview"
      className={cn(
        "w-full max-w-full space-y-md rounded-card border border-rule bg-surface p-lg text-ink shadow-card",
        className,
      )}
    >
      <header className="space-y-xs">
        <div
          role="note"
          className="rounded-lg border border-rule bg-surface-raised px-sm py-xs text-caption text-ink-soft"
        >
          Read-only preview — does not create venue places or move stock.
        </div>
        <div className="space-y-2xs">
          <h2 className="font-serif text-subheading font-normal text-ink">Cellar fit preview</h2>
          <p className="text-body-sm text-ink-soft">
            Inspect candidate bins, scale provenance, and withheld geometry from a{" "}
            <code className="font-mono text-caption text-ink">fit.json</code> payload.
          </p>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Fit preview source"
        className="grid grid-cols-1 gap-1 rounded-card border border-rule bg-surface-sunken/85 p-1 backdrop-blur-sm sm:grid-cols-3 sm:rounded-pill"
      >
        {(["synthetic_diamond", "ios_unknown"] as const).map((presetKey) => (
          <button
            key={presetKey}
            type="button"
            role="tab"
            aria-selected={mode === presetKey}
            onClick={() => selectPreset(presetKey)}
            className={cn(TAB_BASE, mode === presetKey ? TAB_ACTIVE : TAB_IDLE)}
          >
            {FIT_PREVIEW_PRESETS[presetKey].label}
          </button>
        ))}
        <button
          type="button"
          role="tab"
          aria-selected={mode === "custom"}
          onClick={() => {
            setMode("custom");
            setParseError(null);
          }}
          className={cn(TAB_BASE, mode === "custom" ? TAB_ACTIVE : TAB_IDLE)}
        >
          Paste fit.json
        </button>
      </div>

      {mode === "custom" ? (
        <section aria-label="Paste fit.json input" className="space-y-xs">
          <label
            htmlFor="cellar-fit-json-input"
            className="block text-caption font-medium text-ink-soft"
          >
            Paste fit.json snippet
          </label>
          <textarea
            id="cellar-fit-json-input"
            aria-label="fit.json snippet"
            rows={6}
            value={jsonDraft}
            onChange={(event) => setJsonDraft(event.target.value)}
            className="w-full rounded-lg border border-rule-strong bg-surface-sunken p-sm font-mono text-caption text-ink focus-ring"
            spellCheck={false}
          />
          <PressButton tone="primary" size="md" onClick={handleLoadCustomJson}>
            Load fit.json
          </PressButton>
        </section>
      ) : null}

      {parseError ? (
        <div
          role="alert"
          className="rounded-lg border border-risk-ink/40 bg-risk-wash p-sm text-body-sm text-risk-ink"
        >
          <p className="font-medium">Unable to load fit.json preview</p>
          <p className="mt-2xs">{parseError}</p>
        </div>
      ) : null}

      {activeModel ? (
        <div className="space-y-md">
          <div className="flex flex-wrap items-center gap-xs rounded-lg border border-rule bg-surface-raised p-sm">
            <StatusChip tone={STATUS_META[activeModel.rackStatus].tone}>
              {STATUS_META[activeModel.rackStatus].label}
            </StatusChip>
            <StatusChip tone={SCALE_META[activeModel.scaleSource].tone}>
              {SCALE_META[activeModel.scaleSource].label}
            </StatusChip>
            <StatusChip tone="neutral">
              {FAMILY_LABELS[activeModel.rackFamily]}
            </StatusChip>
            {activeModel.coordinateFrame.xOrigin ? (
              <StatusChip
                tone={
                  activeModel.coordinateFrame.isRelativeOrigin
                    ? "attention"
                    : "neutral"
                }
              >
                Origin: {activeModel.coordinateFrame.xOrigin}
              </StatusChip>
            ) : null}
          </div>

          {activeModel.ambiguityNotes.length > 0 ? (
            <section
              aria-label="Ambiguity and withheld geometry notices"
              className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink"
            >
              <p className="font-medium">
                {activeModel.rackStatus === "unknown"
                  ? "Why this view cannot publish bins"
                  : "Ambiguity & withheld geometry"}
              </p>
              <ul className="mt-xs list-disc space-y-2xs pl-md">
                {activeModel.ambiguityNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <CandidateBinMap
            model={activeModel}
            selectedPreviewId={selectedBinId}
            onSelectBin={setSelectedBinId}
          />
        </div>
      ) : !parseError ? (
        <p className="rounded-lg border border-rule bg-surface-sunken p-sm text-body-sm text-grey">
          Paste a <code className="font-mono">fit.json</code> payload and choose Load fit.json to inspect it.
        </p>
      ) : null}
    </article>
  );
}
