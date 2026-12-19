# Pours by weight

Date: 2026-12-19 · Status: PROPOSED. Hardware is not admitted to scope. Slice 9 needs no
hardware. Slice 10 is built against a simulated station until bench results exist.

## Outcome

- **Slice 9, typed grams.** Pick a bottle, read any scale, type the grams. Terroir proposes
  the remaining volume and the pour since the last reading. A person confirms.
- **Slice 10, posted grams.** The station sends the reading for the bottle just picked. It
  waits for a person to confirm.

## Conversion

```
net liquid mass = reading − empty bottle mass − closure mass (when present)
remaining ml    = net liquid mass ÷ density
pour ml         = previous remaining ml − remaining ml
```

- **Empty mass per bottle.** Taken from a sealed weight recorded when the bottle is first
  registered: sealed mass, minus stated volume times density, minus cork and capsule. A
  bottle first seen open has no baseline, so it reports only the change since its previous
  weighing.
- **Density by wine type.** Sweet wine can be about 10% denser than dry, which is more than
  50 g on a full bottle.
- Arithmetic is deterministic code with unit tests. The model does not estimate volume.

## Rules

- A reading becomes a proposal bound to the bottle id and its state version. It changes no
  stock until confirmed through the physical service command
  (`src/domains/custody/physical-command.ts`).
- Refused: a reading above the previous one, a reading outside the bottle's size, a
  missing baseline where an absolute volume is asked for.
- A second confirmation of the same reading changes nothing.
- Posted readings are stored like point-of-sale observations: kept, with no stock effect
  until a person links and confirms them. A device has a key the owner issues and can
  revoke. Stale and replayed readings are rejected. A reading for a bottle that is not the
  one picked is never applied.
- Manual entry of millilitres stays available.

## Proof

Synthetic fixtures: known masses for several bottle formats, a missing baseline, an
impossible reading, a duplicate confirmation, a revoked device, a replayed reading, a
reading for the wrong bottle.

Bench acceptance targets, not yet measured: 100 pours across ten bottle types with 95%
within ±5 g; remaining volume within 15 ml of a known volume; drift within ±10 g over six
hours for an unattended station.
