import type { NewBottles } from "@/domains/pilot/bottles/fake";
import type { Claim } from "@/domains/pilot/bottles/port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Two accounts. The actor of each has the number 100 more. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const actorOf = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const HOME = { locationId: uuid(20), path: ["Home"] };
export const CELLAR = { locationId: uuid(21), path: ["Home", "Basement"] };
export const RACK = { unitId: uuid(22), unitName: "Hall rack", slotName: "Row 2, column 4" };
export const TINTO: NewBottles = { wine: { producerName: "Casa Verde", wineName: "Tinto", vintageKind: "year", vintageYear: 2016 }, place: HOME };

export const GIFT: Claim = { kind: "gift", when: "2019-05", words: "From a cousin", source: "memory", confidence: "sure" };
