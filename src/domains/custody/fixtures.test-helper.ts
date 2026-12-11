import type { PhysicalBottle } from "./physical-command";

export const id = (number: number) => `00000000-0000-0000-0000-${number.toString(16).padStart(12, "0")}`;
export const scope = { actorId: id(1), tenantId: id(2), venueId: id(3) };
export const bottle: PhysicalBottle = {
  tenantId: scope.tenantId, venueId: scope.venueId, bottleId: id(6), lotId: id(5), wineId: id(4),
  capturedCapacityMl: 750, remainingMl: 400, stateVersion: 3, status: "open",
};
export const secondBottle: PhysicalBottle = { ...bottle, bottleId: id(7), remainingMl: 200 };
export const stockRow = {
  tenantId: scope.tenantId, venueId: scope.venueId, wineId: bottle.wineId,
  wineName: "Synthetic Syrah", producerName: "Synthetic Producer", vintageYear: 2020,
  packageVolumeMl: 750, sealedPackageCount: 2,
  locations: [{ binId: id(8), label: "A1" }], openBottles: [bottle, secondBottle],
};

export class TestStorage implements Storage {
  readonly values = new Map<string, string>();
  readFails = false;
  writeMode: "normal" | "throw" | "drop" = "normal";
  removeFails = false;
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) {
    if (this.readFails) throw new Error("synthetic read failure");
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.writeMode === "throw") throw new Error("synthetic write failure");
    if (this.writeMode === "normal") this.values.set(key, value);
  }
  removeItem(key: string) {
    if (this.removeFails) throw new Error("synthetic purge failure");
    this.values.delete(key);
  }
  clear() { this.values.clear(); }
}
