export {
  RACK_FAMILIES,
  RACK_STATUSES,
  SCALE_SOURCES,
  type CandidatePreviewBin,
  type CellarFitPreviewModel,
  type CoordinateFrameSummary,
  type ParseFitPreviewResult,
  type RackFamily,
  type RackStatus,
  type ScaleSource,
} from "./types";

export {
  cellarFitPreviewSchema,
  normalizeScaleSource,
  parseCellarFitPreviewJson,
  rawFitJsonSchema,
  type RawFitJson,
} from "./schema";

export {
  FIT_PREVIEW_PRESETS,
  SYNTHETIC_IOS_UNKNOWN_SAMPLE,
  SYNTHETIC_KNOWN_DIAMOND_RACK,
  type FitPreviewPresetKey,
} from "./fixtures";
