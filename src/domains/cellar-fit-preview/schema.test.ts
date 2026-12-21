import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_IOS_UNKNOWN_SAMPLE,
  SYNTHETIC_KNOWN_DIAMOND_RACK,
  cellarFitPreviewSchema,
  normalizeScaleSource,
  parseCellarFitPreviewJson,
} from "./index";

describe("cellarFitPreviewSchema", () => {
  it("parses the synthetic known diamond rack with local preview IDs and LiDAR provenance", () => {
    const model = cellarFitPreviewSchema.parse(SYNTHETIC_KNOWN_DIAMOND_RACK);

    expect(model.readOnly).toBe(true);
    expect(model.rackStatus).toBe("known");
    expect(model.rackFamily).toBe("diamond_lattice_wall");
    expect(model.scaleSource).toBe("lidar");
    expect(model.rawScaleSource).toBe("lidar_depth");
    expect(model.coordinateFrame.xOrigin).toBe("wall_left_end");
    expect(model.coordinateFrame.isRelativeOrigin).toBe(false);
    expect(model.unknownReason).toBeNull();
    expect(model.ambiguityNotes).toEqual([]);
    expect(model.candidateBins).toHaveLength(8);

    for (const [index, bin] of model.candidateBins.entries()) {
      expect(bin.previewId).toBe(`preview-bin-${index + 1}`);
      expect(bin.visible).toBe(true);
      expect(typeof bin.xMeters).toBe("number");
      expect(typeof bin.zMeters).toBe("number");
      // Strictly local-only preview bin — never a persistent venue place ID.
      expect("venuePlaceId" in bin).toBe(false);
      expect("placeId" in bin).toBe(false);
      expect("place_id" in bin).toBe(false);
    }
  });

  it("parses the iOS unknown sample with zero selectable bins and honest notes", () => {
    const model = cellarFitPreviewSchema.parse(SYNTHETIC_IOS_UNKNOWN_SAMPLE);

    expect(model.readOnly).toBe(true);
    expect(model.rackStatus).toBe("unknown");
    expect(model.rackFamily).toBe("unknown");
    expect(model.scaleSource).toBe("unknown");
    expect(model.candidateBins).toEqual([]);
    expect(model.unknownReason).toContain("No rack family");
    expect(model.ambiguityNotes.length).toBeGreaterThan(0);
    expect(
      model.ambiguityNotes.some((n) => n.includes("no bins are published")),
    ).toBe(true);
  });

  it("marks rackStatus as ambiguous when peak_period, withheld counts, or relative frame exist", () => {
    const payload = {
      ...SYNTHETIC_KNOWN_DIAMOND_RACK,
      scale_source: "prior_camera_height",
      rack: {
        ...SYNTHETIC_KNOWN_DIAMOND_RACK.rack,
        params: {
          ...SYNTHETIC_KNOWN_DIAMOND_RACK.rack.params,
          half_rows: null,
          withheld: ["half_rows", "top_board_z"],
          not_observed: ["left_end", "top"],
        },
        frame: {
          x_origin: "lattice_left_valley",
          z_origin: "estimated_floor",
        },
        ambiguous: [
          {
            param: "peak_period",
            alternatives: [2, 3],
            score_gap: 0.012,
            chosen: 2,
            rule: "shorter period kept as a prior",
          },
        ],
      },
      score: {
        ...SYNTHETIC_KNOWN_DIAMOND_RACK.score,
        diag_share: 0.34,
        diag_share_marginal: true,
      },
    };

    const model = cellarFitPreviewSchema.parse(payload);
    expect(model.rackStatus).toBe("ambiguous");
    expect(model.scaleSource).toBe("assumed");
    expect(model.coordinateFrame.isRelativeOrigin).toBe(true);
    expect(model.withheldFields).toEqual(["half_rows", "top_board_z"]);
    expect(model.notObservedFields).toEqual(["left_end", "top"]);
    expect(model.ambiguityNotes.some((n) => n.includes("peak_period"))).toBe(true);
    expect(model.ambiguityNotes.some((n) => n.includes("Withheld"))).toBe(true);
    expect(model.ambiguityNotes.some((n) => n.includes("Relative origin"))).toBe(true);
    expect(model.ambiguityNotes.some((n) => n.includes("assumed prior"))).toBe(true);
  });

  it("flags bins whose primary-shot projection is null as not visible", () => {
    const payload = {
      ...SYNTHETIC_KNOWN_DIAMOND_RACK,
      bins: [
        { id: "D1", kind: "diamond", capacity: 12, x: 0.42, z: 1.25, px: { center: [248, 192] } },
        { id: "D2", kind: "diamond", capacity: 12, x: 0.84, z: 1.25, px: { center: null } },
      ],
    };

    const model = cellarFitPreviewSchema.parse(payload);
    expect(model.candidateBins[0]?.visible).toBe(true);
    expect(model.candidateBins[1]?.visible).toBe(false);
  });

  it.each([
    ["lidar_depth", "lidar"],
    ["lidar", "lidar"],
    ["rack_height_m", "known_reference"],
    ["rack_height_m_cap", "known_reference"],
    ["known_reference", "known_reference"],
    ["prior_camera_height", "assumed"],
    ["prior_diamond_height", "assumed"],
    ["prior_square_cubby_cell", "assumed"],
    ["prior_single_slot_grid_cell", "assumed"],
    ["assumed", "assumed"],
    [null, "unknown"],
    [undefined, "unknown"],
    ["something_unrecognized", "unknown"],
  ] as const)("maps raw scale_source %s to %s", (raw, expected) => {
    expect(normalizeScaleSource(raw)).toBe(expected);
  });

  it("fails closed when an unknown rack payload attempts to publish candidate bins", () => {
    const invalidUnknown = {
      ...SYNTHETIC_IOS_UNKNOWN_SAMPLE,
      bins: [{ id: "D1", kind: "diamond", capacity: 12, x: 0.5, z: 1.0 }],
    };

    const result = parseCellarFitPreviewJson(JSON.stringify(invalidUnknown));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("Unknown rack results must not publish candidate bins");
    }
  });

  it("fails closed cleanly on malformed JSON or schema violations", () => {
    const badSyntax = parseCellarFitPreviewJson("{ not valid json");
    expect(badSyntax.ok).toBe(false);
    if (!badSyntax.ok) {
      expect(badSyntax.error).toContain("Invalid fit.json syntax");
    }

    const missingRack = parseCellarFitPreviewJson(JSON.stringify({ version: 1, bins: [] }));
    expect(missingRack.ok).toBe(false);
    if (!missingRack.ok) {
      expect(missingRack.error).toContain("Invalid fit.json contract");
    }
  });
});
