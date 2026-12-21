"use client";

import type { CandidatePreviewBin, CellarFitPreviewModel } from "@/domains/cellar-fit-preview";
import { cn } from "@/lib/utils";

interface CandidateBinMapProps {
  readonly model: CellarFitPreviewModel;
  readonly selectedPreviewId: string | null;
  readonly onSelectBin: (previewId: string) => void;
}

const SVG_WIDTH = 360;
const SVG_HEIGHT = 200;
const PAD_X = 42;
const PAD_Y = 30;

function computePositions(bins: readonly CandidatePreviewBin[]) {
  const xs = bins.map((b) => b.xMeters);
  const zs = bins.map((b) => b.zMeters);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const spanX = maxX - minX || 1;
  const spanZ = maxZ - minZ || 1;
  const innerW = SVG_WIDTH - PAD_X * 2;
  const innerH = SVG_HEIGHT - PAD_Y * 2;

  return bins.map((bin) => {
    const nx = bins.length === 1 || maxX === minX ? 0.5 : (bin.xMeters - minX) / spanX;
    const nz = bins.length === 1 || maxZ === minZ ? 0.5 : (bin.zMeters - minZ) / spanZ;
    return {
      bin,
      cx: PAD_X + nx * innerW,
      cy: PAD_Y + (1 - nz) * innerH,
    };
  });
}

function isDiamondKind(kind: string): boolean {
  return kind === "diamond" || kind.startsWith("half-");
}

export function CandidateBinMap({
  model,
  selectedPreviewId,
  onSelectBin,
}: CandidateBinMapProps) {
  if (model.rackStatus === "unknown" || model.candidateBins.length === 0) {
    return (
      <section
        aria-label="Candidate bin map"
        data-testid="fit-unknown-empty-state"
        className="rounded-lg border border-edge bg-surface-sunken p-md"
      >
        <p className="text-body-sm font-medium text-ink">
          No selectable candidate bins
        </p>
        <p className="mt-3xs text-body-sm text-ink-soft">
          {model.unknownReason ??
            "This capture did not verify enough rack geometry to publish candidate bins."}
        </p>
        <p className="mt-xs text-caption text-grey">
          The preview withholds all bins whenever rack family or supporting geometry cannot be verified.
        </p>
      </section>
    );
  }

  const plotted = computePositions(model.candidateBins);
  const selectedBin =
    model.candidateBins.find((b) => b.previewId === selectedPreviewId) ??
    model.candidateBins[0];

  return (
    <section aria-label="Candidate bin map" className="space-y-sm">
      <div className="overflow-hidden rounded-lg border border-rule-strong bg-surface-sunken p-xs">
        <svg
          role="img"
          aria-label={`Read-only candidate bin map with ${model.candidateBins.length} local preview bins`}
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="h-auto w-full max-w-full"
        >
          <rect
            x={8}
            y={8}
            width={SVG_WIDTH - 16}
            height={SVG_HEIGHT - 16}
            rx={10}
            className="fill-surface stroke-rule"
            strokeWidth={1}
          />
          {plotted.map(({ bin, cx, cy }) => {
            const isSelected = bin.previewId === selectedBin?.previewId;
            const shortNum = bin.previewId.replace("preview-bin-", "#");
            const diamond = isDiamondKind(bin.kind);
            const shapeClass = cn(
              "transition-colors",
              isSelected
                ? "fill-primary stroke-lit"
                : bin.visible
                  ? "fill-wash stroke-edge"
                  : "fill-surface-sunken stroke-grey",
            );

            return (
              <g
                key={bin.previewId}
                transform={`translate(${cx}, ${cy})`}
                onClick={() => onSelectBin(bin.previewId)}
                className="cursor-pointer"
              >
                <title>
                  {`${bin.previewId} (${bin.fitBinLabel}, ${bin.kind}, x=${bin.xMeters}m, z=${bin.zMeters}m)`}
                </title>
                {diamond ? (
                  <polygon
                    points="0,-20 22,0 0,20 -22,0"
                    className={shapeClass}
                    strokeWidth={isSelected ? 2 : 1.25}
                    strokeDasharray={bin.visible ? undefined : "3 2"}
                  />
                ) : (
                  <rect
                    x={-20}
                    y={-15}
                    width={40}
                    height={30}
                    rx={4}
                    className={shapeClass}
                    strokeWidth={isSelected ? 2 : 1.25}
                    strokeDasharray={bin.visible ? undefined : "3 2"}
                  />
                )}
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={cn(
                    "select-none font-mono text-[10px] font-medium",
                    isSelected ? "fill-seal-ink" : "fill-ink",
                  )}
                >
                  {shortNum}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="mt-2xs flex flex-wrap items-center justify-between gap-xs px-2xs text-micro text-grey">
          <span>Wall x (left → right) · z (floor ↑)</span>
          <span>Local preview IDs only</span>
        </div>
      </div>

      <div
        role="group"
        aria-label="Inspectable candidate bins"
        className="grid grid-cols-2 gap-xs sm:grid-cols-4"
      >
        {model.candidateBins.map((bin) => {
          const isSelected = bin.previewId === selectedBin?.previewId;
          return (
            <button
              key={bin.previewId}
              type="button"
              data-preview-bin-id={bin.previewId}
              aria-pressed={isSelected}
              onClick={() => onSelectBin(bin.previewId)}
              className={cn(
                "flex min-h-11 min-w-11 flex-col items-start justify-center rounded-md border px-sm py-3xs text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                isSelected
                  ? "border-primary bg-primary text-seal-ink"
                  : "border-edge bg-surface text-ink hover:bg-surface-raised",
              )}
            >
              <span className="font-mono text-caption font-medium">
                {bin.previewId}
              </span>
              <span
                className={cn(
                  "text-micro",
                  isSelected ? "text-seal-ink/80" : "text-grey",
                )}
              >
                {bin.fitBinLabel} · {bin.visible ? "In view" : "Off-view"}
              </span>
            </button>
          );
        })}
      </div>

      {selectedBin ? (
        <div
          data-testid="selected-bin-inspector"
          className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-xs">
            <span className="font-mono font-medium text-ink">
              {selectedBin.previewId}
            </span>
            <span className="text-caption text-grey">
              {selectedBin.visible ? "Visible in shot" : "Not projected in primary shot"}
            </span>
          </div>
          <dl className="mt-xs grid grid-cols-2 gap-xs text-caption text-ink-soft sm:grid-cols-4">
            <div>
              <dt className="text-grey">Fit label</dt>
              <dd className="font-mono text-ink">{selectedBin.fitBinLabel}</dd>
            </div>
            <div>
              <dt className="text-grey">Kind</dt>
              <dd className="text-ink">{selectedBin.kind}</dd>
            </div>
            <div>
              <dt className="text-grey">Coordinates</dt>
              <dd className="font-mono text-ink">
                {selectedBin.xMeters.toFixed(2)}m, {selectedBin.zMeters.toFixed(2)}m
              </dd>
            </div>
            <div>
              <dt className="text-grey">Est. capacity</dt>
              <dd className="font-mono text-ink">
                {selectedBin.capacity !== null ? `${selectedBin.capacity} btl` : "—"}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </section>
  );
}
