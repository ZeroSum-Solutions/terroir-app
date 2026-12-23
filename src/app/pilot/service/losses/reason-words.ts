import type { CompReason, WriteOffReason } from "@/domains/custody/write-off";

export const WRITE_OFF_WORD: Record<WriteOffReason, string> = { broken: "Broken", corked: "Corked", spoiled: "Spoiled", spilled: "Spilled", other: "Other" };
export const COMP_WORD: Record<CompReason, string> = { guest: "Guest", staff: "Staff", tasting: "Tasting", other: "Other" };
