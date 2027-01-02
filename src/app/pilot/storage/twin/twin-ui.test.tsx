import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { START } from "../photo-fit";
import { CutoutStudio } from "./cutout-studio";
import { RoomComposer } from "./room-composer";
import type { OpeningGeometry, RoomWall } from "./scene-types";
import { TwinInspector } from "./twin-inspector";
import { UnitPicture } from "./unit-picture";

afterEach(async () => {
  await cleanup();
});

const caseOpening: OpeningGeometry = {
  key: "1/1",
  row: 1,
  column: 1,
  linkedAddress: { row: 1, column: 1 },
  kind: "case",
  zoneId: null,
  label: "Case R1·C1",
  polygon: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0, y: 0.5 }],
  center: { x: 0.25, y: 0.25 },
  width: 0.5,
  height: 0.5,
  depthLayers: 1,
  holds: 12,
  pile: false,
  observed: true,
};

const barrelOpening: OpeningGeometry = {
  ...caseOpening,
  key: "1/2",
  column: 2,
  linkedAddress: null,
  kind: "barrel",
  label: "Barrel R1·C2",
  holds: 1,
};

const unlinkedZoneOpening: OpeningGeometry = {
  ...caseOpening,
  key: "3/1",
  row: 3,
  column: 1,
  linkedAddress: null,
  kind: "rack",
  zoneId: "zone-1",
  label: "Slot R3·C1",
};

describe("TwinInspector for OWC wooden cases, barrels, and unlinked cutouts", () => {
  it("toggles an OWC wooden case lid in 3D and shows interior bottle slots", async () => {
    const onUpdateCase = vi.fn();
    const shown = await mount(
      <TwinInspector
        opening={caseOpening}
        bottles={[{ address: { row: 1, column: 1, place: 1 }, bottleId: "b1", producerName: "Domaine Valmont", wineName: "Clos", vintageLabel: "2015", volumeMl: 750 }]}
        diff={{ key: "1/1", status: "matched", liveCount: 1, photoCount: 1, occupiedPlaces: [1], movedFromKey: null, note: null }}
        tenantId="t1"
        barrel={undefined}
        caseMeta={{ sealed: true, format: "6x750ml", lidOpen: false, labelText: "OWC" }}
        onUpdateBarrel={vi.fn()}
        onUpdateCase={onUpdateCase}
        onOpenSlotSheet={vi.fn()}
        onClearSelection={vi.fn()}
      />,
    );
    expect(shown.textContent).toContain("Photo matches cellar");
    expect(shown.textContent).toContain("Bottle history");
    expect(shown.textContent).toContain("Manage bottles");
    const openBtn = [...shown.querySelectorAll("button")].find((b) => b.textContent?.includes("Open case lid in 3D"))!;
    await click(openBtn);
    expect(onUpdateCase).toHaveBeenCalledWith("1/1", expect.objectContaining({ lidOpen: true, sealed: false }));
  });

  it("never fabricates live barrel facts, validates drafts, and hides Manage bottles on unlinked openings", async () => {
    const onUpdateBarrel = vi.fn();
    const shown = await mount(
      <TwinInspector
        opening={barrelOpening}
        bottles={[]}
        diff={undefined}
        tenantId="t1"
        barrel={undefined}
        caseMeta={undefined}
        onUpdateBarrel={onUpdateBarrel}
        onUpdateCase={vi.fn()}
        onOpenSlotSheet={vi.fn()}
        onClearSelection={vi.fn()}
      />,
    );
    expect(shown.textContent).toContain("Barrel details not described yet.");
    expect(shown.textContent).not.toContain("Manage bottles");

    // Opening editor and saving an empty lot name must surface a validation alert instead of saving.
    const describeBtn = [...shown.querySelectorAll("button")].find((b) => b.textContent?.includes("Describe barrel"))!;
    await click(describeBtn);
    const saveBtn = [...shown.querySelectorAll("button")].find((b) => b.textContent?.includes("Save barrel"))!;
    await click(saveBtn);
    expect(shown.querySelector('[role="alert"]')?.textContent).toContain("cask lot name");
    expect(onUpdateBarrel).not.toHaveBeenCalled();

    await cleanup();
    const unlinked = await mount(
      <TwinInspector
        opening={unlinkedZoneOpening}
        bottles={[]}
        diff={undefined}
        tenantId="t1"
        barrel={undefined}
        caseMeta={undefined}
        onUpdateBarrel={vi.fn()}
        onUpdateCase={vi.fn()}
        onOpenSlotSheet={vi.fn()}
        onClearSelection={vi.fn()}
      />,
    );
    expect(unlinked.textContent).toContain("not linked to a canonical rack row");
    expect(unlinked.textContent).not.toContain("Manage bottles");
  });
});

describe("RoomComposer, UnitPicture, and CutoutStudio", () => {
  it("adds multi-wall room sections with an honest adjacent-wall geometry note", async () => {
    let walls: RoomWall[] = [];
    const onChange = vi.fn((next: RoomWall[]) => { walls = next; });
    const shown = await mount(<RoomComposer walls={walls} onChangeWalls={onChange} />);
    expect(shown.textContent).toContain("neutral room frames only — never duplicate bottles");
    const leftBtn = [...shown.querySelectorAll("button")].find((b) => b.textContent?.includes("Left wall"))!;
    await click(leftBtn);
    expect(onChange).toHaveBeenCalled();
    expect(walls).toHaveLength(2);
    expect(walls[1].placement).toBe("left_turn");
  });

  it("defaults UnitPicture to the 2D photo and offers the 3D cutout twin toggle", async () => {
    const shown = await mount(
      <UnitPicture
        accountId="acct-1"
        tenantId="ten-1"
        opened={{
          unit: {
            unitId: "u1",
            unitVersion: 1,
            name: "Main Wall",
            look: "rack",
            place: { placeId: "p1", path: ["Cellar"] },
            filled: 0,
            photo: { mediaId: "m1", description: "Main wall", width: 1200, height: 900, corners: START },
            rows: [{ columns: 2, holds: 1, pile: false, missing: [], height: 10 }],
          },
          bottles: [],
        }}
        photo={{ mediaId: "m1", description: "Main wall", width: 1200, height: 900, corners: START }}
        lit={null}
        stale={false}
        old={false}
        onPress={vi.fn()}
        onPressTwin={vi.fn()}
        onGone={vi.fn()}
      />,
    );
    expect(shown.querySelector("img")).not.toBeNull();
    expect(shown.textContent).toContain("Open 3D cutout twin");
  });

  it("renders the standalone CutoutStudio and degrades cleanly when WebGL2 is absent in happy-dom", async () => {
    const onClose = vi.fn();
    const shown = await mount(<CutoutStudio onClose={onClose} />);
    expect(shown.textContent).toContain("Real-photo 3D cellar cutout studio");
    expect(shown.textContent).toContain("Choose real cellar photo");
    expect(shown.textContent).toContain("WebGL2 is unavailable in this browser");
    const closeBtn = [...shown.querySelectorAll("button")].find((b) => b.textContent?.includes("Close studio"))!;
    await click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
