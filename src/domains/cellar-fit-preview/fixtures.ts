import type { RawFitJson } from "./schema";

/**
 * Clean synthetic diamond lattice fit result for read-only UI previewing.
 * Generated strictly from synthetic geometry — zero private photos or customer data.
 */
export const SYNTHETIC_KNOWN_DIAMOND_RACK: RawFitJson = {
  version: 1,
  source: "synthetic://diamond-lattice-demo",
  primary_shot: "center",
  scale_source: "lidar_depth",
  rack: {
    type: "diamond_lattice_wall",
    params: {
      W: 0.42,
      H: 0.42,
      aspect_H_over_W: 1.0,
      half_rows: 4,
      peak_period: 2,
      diamond_columns: 4,
      diamond_columns_visible: 4,
      lattice_periods: 2,
      valley_z: 0.62,
      top_board_z: 1.46,
      rack_top_z: 1.46,
      not_observed: [],
      withheld: [],
    },
    observed: {
      left_end: true,
      right_end: true,
      ends_in_view: true,
      valley: true,
      two_valleys: true,
      peaks: true,
      top: true,
      top_above_valley: true,
    },
    frame: {
      x_origin: "wall_left_end",
      z_origin: "floor",
      axes: "x along the wall to the right, y into the wall, z up; metres; rack front face at y = 0",
    },
    sections: [
      {
        kind: "diamond_lattice",
        half_rows: 4,
        peak_period: 2,
        width: 4,
        extent: {
          left: "lattice_end",
          right: "end_board",
          top: "top_board",
        },
      },
    ],
    scale_source: "lidar_depth",
    ambiguous: [],
  },
  bins: [
    { id: "D1", kind: "diamond", capacity: 12, x: 0.42, z: 1.25, px: { center: [248.5, 192.0] } },
    { id: "D2", kind: "diamond", capacity: 12, x: 0.84, z: 1.25, px: { center: [422.0, 192.0] } },
    { id: "D3", kind: "diamond", capacity: 12, x: 1.26, z: 1.25, px: { center: [596.0, 192.0] } },
    { id: "D4", kind: "diamond", capacity: 12, x: 1.68, z: 1.25, px: { center: [770.0, 192.0] } },
    { id: "D5", kind: "diamond", capacity: 12, x: 0.42, z: 0.83, px: { center: [248.5, 368.0] } },
    { id: "D6", kind: "diamond", capacity: 12, x: 0.84, z: 0.83, px: { center: [422.0, 368.0] } },
    { id: "D7", kind: "diamond", capacity: 12, x: 1.26, z: 0.83, px: { center: [596.0, 368.0] } },
    { id: "D8", kind: "diamond", capacity: 12, x: 1.68, z: 0.83, px: { center: [770.0, 368.0] } },
  ],
  score: {
    edge_match: 0.912,
    reprojection_px: 1.42,
    diag_share: 0.64,
    diag_share_marginal: false,
  },
  warnings: [],
};

/**
 * Mirrors the iOS `capture-sample` 3-shot bundle (`left`, `middle`, `right`)
 * when classical geometry cannot verify a single rack family: `rack.type` is
 * `unknown`, `bins` is strictly empty, and warnings explain why no bins are published.
 */
export const SYNTHETIC_IOS_UNKNOWN_SAMPLE: RawFitJson = {
  version: 1,
  source: "synthetic://ios-capture-sample-unknown",
  primary_shot: null,
  scale_source: null,
  rack: {
    type: "unknown",
    params: null,
    sections: [],
    observed: {},
    ambiguous: [],
    reason:
      "No rack family (diamond lattice, square cubby, single-slot grid) is supported by the capture shots with enough evidence.",
  },
  bins: [],
  score: {},
  warnings: [
    "shot left: a grid of lines was found but not claimed as a rack: insufficient cell interior depth or board-span evidence",
    "shot middle: diamond lattice not claimed: only 19% of the board edges are diagonal (need 28%)",
    "shot right: optional camera intrinsics and gravity were null; wall orientation could not be verified",
    "no rack fitted: the rack type is unknown and no bins are published",
  ],
};

export type FitPreviewPresetKey = "synthetic_diamond" | "ios_unknown";

export const FIT_PREVIEW_PRESETS: Readonly<
  Record<
    FitPreviewPresetKey,
    {
      readonly label: string;
      readonly shortDescription: string;
      readonly payload: RawFitJson;
    }
  >
> = {
  synthetic_diamond: {
    label: "Synthetic diamond",
    shortDescription: "Known synthetic diamond lattice wall with LiDAR scale",
    payload: SYNTHETIC_KNOWN_DIAMOND_RACK,
  },
  ios_unknown: {
    label: "iOS unknown sample",
    shortDescription: "3-shot iOS capture abstention with zero selectable bins",
    payload: SYNTHETIC_IOS_UNKNOWN_SAMPLE,
  },
};
