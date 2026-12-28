import type { NewRow, Row } from "@/domains/pilot/storage/port";

export const asBefore = (rows: readonly Row[]): NewRow[] => rows.map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } }));
