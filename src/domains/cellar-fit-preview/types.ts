export const RACK_STATUSES = ["known", "unknown", "ambiguous"] as const;
export type RackStatus = (typeof RACK_STATUSES)[number];

export const SCALE_SOURCES = [
  "lidar",
  "known_reference",
  "assumed",
  "unknown",
] as const;
export type ScaleSource = (typeof SCALE_SOURCES)[number];

export const RACK_FAMILIES = [
  "diamond_lattice_wall",
  "diamond_lattice",
  "square_cubby",
  "single_slot_grid",
  "unknown",
] as const;
export type RackFamily = (typeof RACK_FAMILIES)[number];

export interface CandidatePreviewBin {
  readonly previewId: `preview-bin-${number}`;
  readonly fitBinLabel: string;
  readonly kind: string;
  readonly capacity: number | null;
  readonly xMeters: number;
  readonly zMeters: number;
  readonly visible: boolean;
}

export interface CoordinateFrameSummary {
  readonly xOrigin: string | null;
  readonly zOrigin: string | null;
  readonly isRelativeOrigin: boolean;
  readonly axes: string | null;
}

export interface CellarFitPreviewModel {
  readonly readOnly: true;
  readonly version: number;
  readonly rackStatus: RackStatus;
  readonly rackFamily: RackFamily;
  readonly scaleSource: ScaleSource;
  readonly rawScaleSource: string | null;
  readonly primaryShot: string | null;
  readonly coordinateFrame: CoordinateFrameSummary;
  readonly unknownReason: string | null;
  readonly ambiguityNotes: readonly string[];
  readonly withheldFields: readonly string[];
  readonly notObservedFields: readonly string[];
  readonly candidateBins: readonly CandidatePreviewBin[];
  readonly edgeMatch: number | null;
  readonly reprojectionPx: number | null;
}

export type ParseFitPreviewResult =
  | { readonly ok: true; readonly data: CellarFitPreviewModel }
  | { readonly ok: false; readonly error: string };
