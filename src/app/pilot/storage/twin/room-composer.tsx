"use client";

import { Plus, Trash2 } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { INPUT } from "../../setup/setup-api";
import { WALL_PLACEMENTS, type RoomWall, type WallPlacement } from "./scene-types";
import styles from "./twin.module.css";

const PLACEMENT_LABELS: Readonly<Record<WallPlacement, string>> = {
  straight: "Adjacent straight wall",
  left_turn: "Left wall (90° turn)",
  right_turn: "Right wall (90° turn)",
  opposite: "Opposite wall (180°)",
};

export type RoomComposerProps = {
  walls: readonly RoomWall[];
  onChangeWalls: (walls: RoomWall[]) => void;
};

/**
 * Multi-wall 3D Cellar Room composer: arrange adjacent room walls around the primary
 * photographed wall. Unphotographed walls render strictly as neutral architectural frames
 * (never duplicating the primary wall's photo or bottles).
 */
export function RoomComposer({ walls, onChangeWalls }: RoomComposerProps) {
  function addWall(placement: WallPlacement) {
    if (walls.length >= 8) return;
    const base: RoomWall[] = walls.length > 0
      ? [...walls]
      : [{ wallId: "wall-1", name: "Main wall", placement: "straight", widthRatio: 1, heightRatio: 1, unitId: null }];
    const idx = base.length + 1;
    const names: Readonly<Record<WallPlacement, string>> = {
      straight: `Adjacent wall ${idx}`,
      left_turn: `Left wall ${idx}`,
      right_turn: `Right wall ${idx}`,
      opposite: `Opposite wall ${idx}`,
    };
    base.push({
      wallId: `wall-${Date.now()}-${idx}`,
      name: names[placement],
      placement,
      widthRatio: 1,
      heightRatio: 1,
      unitId: null,
    });
    onChangeWalls(base);
  }

  function updateWall(wallId: string, patch: Partial<RoomWall>) {
    onChangeWalls(walls.map((w) => {
      if (w.wallId !== wallId) return w;
      const nextName = patch.name !== undefined ? (patch.name.trim() || w.name) : w.name;
      return { ...w, ...patch, name: nextName };
    }));
  }

  function removeWall(wallId: string) {
    const next = walls.filter((w) => w.wallId !== wallId);
    onChangeWalls(next.length <= 1 ? [] : next);
  }

  return (
    <section className="grid gap-sm rounded-lg border border-rule-strong bg-surface-raised p-md" aria-label="3D cellar room walls">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div>
          <h3 className="font-serif text-subheading">Multi-wall 3D cellar room</h3>
          <p className="text-body-sm text-ink-soft">
            Place left, right, or opposite walls to orbit wider around your cellar. Unphotographed walls show neutral room frames only — never duplicate bottles.
          </p>
        </div>
        <div className="flex flex-wrap gap-xs">
          <PressButton size="sm" onClick={() => addWall("left_turn")}><Plus size={14} aria-hidden="true" /><span>Left wall</span></PressButton>
          <PressButton size="sm" onClick={() => addWall("right_turn")}><Plus size={14} aria-hidden="true" /><span>Right wall</span></PressButton>
          <PressButton size="sm" onClick={() => addWall("opposite")}><Plus size={14} aria-hidden="true" /><span>Opposite wall</span></PressButton>
        </div>
      </div>

      {walls.length === 0 ? (
        <p className="text-body-sm text-ink-soft">Single-wall view active (±16° bounded orbit). Add an adjacent wall to compose a walk-in room.</p>
      ) : (
        <div className={styles.wallStrip}>
          {walls.map((wall, idx) => (
            <div key={wall.wallId} className={styles.wallCard}>
              <div className="flex items-center justify-between gap-xs">
                <strong className="text-body-sm">Wall {idx + 1}</strong>
                {idx > 0 ? (
                  <button
                    type="button"
                    aria-label={`Remove ${wall.name}`}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill border border-rule bg-surface text-ink focus-ring"
                    onClick={() => removeWall(wall.wallId)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <input
                aria-label={`Name of wall ${idx + 1}`}
                maxLength={80}
                className={INPUT}
                defaultValue={wall.name}
                onBlur={(e) => updateWall(wall.wallId, { name: e.target.value })}
              />
              {idx > 0 ? (
                <SelectField
                  aria-label={`Placement of wall ${idx + 1}`}
                  className={INPUT}
                  value={wall.placement}
                  onChange={(e) => updateWall(wall.wallId, { placement: e.target.value as WallPlacement })}
                >
                  {WALL_PLACEMENTS.map((p) => (
                    <option key={p} value={p}>{PLACEMENT_LABELS[p]}</option>
                  ))}
                </SelectField>
              ) : (
                <p className="text-body-sm text-ink-soft">Primary photographed wall (0°)</p>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
