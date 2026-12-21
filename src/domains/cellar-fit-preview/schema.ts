import { z } from "zod";
import {
  RACK_FAMILIES,
  type CandidatePreviewBin,
  type CellarFitPreviewModel,
  type ParseFitPreviewResult,
  type RackStatus,
  type ScaleSource,
} from "./types";

const RELATIVE_X_ORIGINS = new Set([
  "lattice_left_valley",
  "grid_left_visible_line",
]);

const pixelPairSchema = z.tuple([z.number().finite(), z.number().finite()]);

const rawAmbiguityItemSchema = z
  .object({
    param: z.string().min(1),
    alternatives: z.array(z.union([z.number(), z.string()])).optional(),
    score_gap: z.number().finite().nullable().optional(),
    chosen: z.union([z.number(), z.string()]).nullable().optional(),
    rule: z.string().nullable().optional(),
  })
  .passthrough();

const rawFrameSchema = z
  .object({
    x_origin: z.string().min(1).nullable().optional(),
    z_origin: z.string().min(1).nullable().optional(),
    axes: z.string().nullable().optional(),
  })
  .passthrough();

const rawRackParamsSchema = z
  .object({
    not_observed: z.array(z.string()).optional(),
    withheld: z.array(z.string()).optional(),
    half_rows: z.number().int().nullable().optional(),
    peak_period: z.number().int().nullable().optional(),
    diamond_columns: z.number().int().nullable().optional(),
    cols: z.number().int().nullable().optional(),
    rows: z.number().int().nullable().optional(),
  })
  .passthrough();

const rawBinSchema = z
  .object({
    id: z.string().min(1),
    kind: z.string().min(1),
    capacity: z.number().int().nonnegative().nullable().optional(),
    x: z.number().finite(),
    z: z.number().finite(),
    px: z.record(z.string(), pixelPairSchema.nullable()).nullable().optional(),
  })
  .passthrough();

const rawRackSchema = z
  .object({
    type: z.enum(RACK_FAMILIES),
    reason: z.string().nullable().optional(),
    params: rawRackParamsSchema.nullable().optional(),
    observed: z.record(z.string(), z.boolean()).nullable().optional(),
    frame: rawFrameSchema.nullable().optional(),
    ambiguous: z.array(rawAmbiguityItemSchema).optional(),
    sections: z.array(z.record(z.string(), z.unknown())).optional(),
    scale_source: z.string().nullable().optional(),
  })
  .passthrough();

const rawScoreSchema = z
  .object({
    edge_match: z.number().finite().nullable().optional(),
    reprojection_px: z.number().finite().nullable().optional(),
    diag_share: z.number().finite().nullable().optional(),
    diag_share_marginal: z.boolean().nullable().optional(),
  })
  .passthrough();

export const rawFitJsonSchema = z
  .object({
    version: z.number().int().min(1),
    source: z.string().nullable().optional(),
    primary_shot: z.string().nullable().optional(),
    rack: rawRackSchema,
    scale_source: z.string().nullable().optional(),
    bins: z.array(rawBinSchema),
    score: rawScoreSchema.nullable().optional(),
    warnings: z.array(z.string()).optional(),
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (data.rack.type === "unknown" && data.bins.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["bins"],
        message: "Unknown rack results must not publish candidate bins.",
      });
    }
  });

export type RawFitJson = z.input<typeof rawFitJsonSchema>;

export function normalizeScaleSource(raw: string | null | undefined): ScaleSource {
  if (!raw) return "unknown";
  const value = raw.trim().toLowerCase();
  if (value === "lidar_depth" || value === "lidar") return "lidar";
  if (
    value === "rack_height_m" ||
    value === "rack_height_m_cap" ||
    value === "known_reference"
  ) {
    return "known_reference";
  }
  if (value === "assumed" || value.startsWith("prior_")) return "assumed";
  return "unknown";
}

function isBinVisible(
  bin: z.infer<typeof rawBinSchema>,
  primaryShot: string | null,
): boolean {
  if (!bin.px) return true;
  if (primaryShot && primaryShot in bin.px) {
    return bin.px[primaryShot] !== null;
  }
  const projections = Object.values(bin.px);
  return projections.length > 0 && projections.some((coords) => coords !== null);
}

function collectAmbiguityNotes(
  data: z.infer<typeof rawFitJsonSchema>,
  scaleSource: ScaleSource,
  isRelativeOrigin: boolean,
): readonly string[] {
  const notes: string[] = [];
  if (data.rack.reason) notes.push(data.rack.reason);
  for (const item of data.rack.ambiguous ?? []) {
    const alts = item.alternatives?.length ? ` (${item.alternatives.join(" vs ")})` : "";
    const rule = item.rule ? ` — ${item.rule}` : "";
    notes.push(`Ambiguous ${item.param}${alts}${rule}.`);
  }
  const withheld = data.rack.params?.withheld ?? [];
  if (withheld.length > 0) notes.push(`Withheld geometry/counts: ${withheld.join(", ")}.`);
  const notObserved = data.rack.params?.not_observed ?? [];
  if (notObserved.length > 0) notes.push(`Not observed in view: ${notObserved.join(", ")}.`);
  if (isRelativeOrigin) {
    notes.push(
      `Relative origin (${data.rack.frame?.x_origin}): coordinates are measured from the first visible feature, not a wall end.`,
    );
  }
  if (data.score?.diag_share_marginal) {
    notes.push("Diagonal-edge share is marginal; lattice claim is uncertain.");
  }
  if (scaleSource === "assumed") {
    notes.push("Dimensions use an assumed prior rather than LiDAR or a measured reference.");
  }
  for (const warning of data.warnings ?? []) {
    if (warning.trim()) notes.push(warning.trim());
  }
  return Array.from(new Set(notes));
}

export const cellarFitPreviewSchema = rawFitJsonSchema.transform(
  (data): CellarFitPreviewModel => {
    const rawScaleSource = data.scale_source ?? data.rack.scale_source ?? null;
    const scaleSource = normalizeScaleSource(rawScaleSource);
    const primaryShot = data.primary_shot ?? null;
    const xOrigin = data.rack.frame?.x_origin ?? null;
    const zOrigin = data.rack.frame?.z_origin ?? null;
    const isRelativeOrigin = xOrigin !== null && RELATIVE_X_ORIGINS.has(xOrigin);
    const withheldFields = data.rack.params?.withheld ?? [];
    const notObservedFields = data.rack.params?.not_observed ?? [];
    const hasAmbiguity =
      (data.rack.ambiguous?.length ?? 0) > 0 ||
      withheldFields.length > 0 ||
      notObservedFields.length > 0 ||
      isRelativeOrigin ||
      Boolean(data.score?.diag_share_marginal);

    const rackStatus: RackStatus =
      data.rack.type === "unknown" ? "unknown" : hasAmbiguity ? "ambiguous" : "known";

    const unknownReason =
      rackStatus === "unknown"
        ? (data.rack.reason ??
          data.warnings?.find((w) => w.toLowerCase().includes("unknown")) ??
          "No supported rack geometry could be verified from this capture; zero candidate bins are published.")
        : null;

    const candidateBins: CandidatePreviewBin[] =
      rackStatus === "unknown"
        ? []
        : data.bins.map((bin, index) => ({
            previewId: `preview-bin-${index + 1}` as const,
            fitBinLabel: bin.id,
            kind: bin.kind,
            capacity: bin.capacity ?? null,
            xMeters: bin.x,
            zMeters: bin.z,
            visible: isBinVisible(bin, primaryShot),
          }));

    return {
      readOnly: true,
      version: data.version,
      rackStatus,
      rackFamily: data.rack.type,
      scaleSource,
      rawScaleSource,
      primaryShot,
      coordinateFrame: {
        xOrigin,
        zOrigin,
        isRelativeOrigin,
        axes: data.rack.frame?.axes ?? null,
      },
      unknownReason,
      ambiguityNotes: collectAmbiguityNotes(data, scaleSource, isRelativeOrigin),
      withheldFields,
      notObservedFields,
      candidateBins,
      edgeMatch: data.score?.edge_match ?? null,
      reprojectionPx: data.score?.reprojection_px ?? null,
    };
  },
);

export function parseCellarFitPreviewJson(rawText: string): ParseFitPreviewResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Malformed JSON";
    return { ok: false, error: `Invalid fit.json syntax: ${detail}` };
  }
  const result = cellarFitPreviewSchema.safeParse(parsed);
  if (!result.success) {
    const first = result.error.issues[0];
    const location = first?.path.length ? `${first.path.join(".")}: ` : "";
    return {
      ok: false,
      error: `Invalid fit.json contract (${location}${first?.message ?? "schema mismatch"})`,
    };
  }
  return { ok: true, data: result.data };
}
